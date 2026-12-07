// Documentos de seguridad social que se generan en el navegador:
// lectura del PDF de Aportes en Linea, certificacion para clientes,
// paquete (certificacion + planillas) y plantilla de cargue de Aportes en Linea.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import {
  ADMIN_NAMES,
  groupPdfItems,
  parsePlanillaLines,
  periodLabel,
  type ParsedPlanilla,
  type PeriodStatus,
  type SsConfig,
  type SsWorker,
  type WorkerEstimate
} from "./social-security";

// ---------------------------------------------------------------------
// Lectura del PDF
// ---------------------------------------------------------------------

export async function readPlanillaPdf(file: File): Promise<ParsedPlanilla & { lines: string[] }> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const lines: string[] = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    const items = (content.items as Array<{ str?: string; transform?: number[] }>)
      .filter((item) => typeof item.str === "string" && item.transform)
      .map((item) => ({ str: item.str as string, x: (item.transform as number[])[4], y: (item.transform as number[])[5] }));
    lines.push(...groupPdfItems(items));
  }
  await doc.destroy();
  return { ...parsePlanillaLines(lines), lines };
}

// ---------------------------------------------------------------------
// Certificacion
// ---------------------------------------------------------------------

const NAVY = rgb(0.06, 0.14, 0.22);
const GOLD = rgb(0.9, 0.68, 0.18);
const GRAY = rgb(0.37, 0.43, 0.48);
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

const money = (value: number) => `$ ${Math.round(value).toLocaleString("es-CO")}`;
const dateEs = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
};

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const test = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(test, size) > width && line) {
        out.push(line);
        line = word;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

async function loadLogo(doc: PDFDocument) {
  try {
    const response = await fetch("/logo-arenas.png");
    if (!response.ok) return null;
    return await doc.embedPng(new Uint8Array(await response.arrayBuffer()));
  } catch {
    return null;
  }
}

export interface CertificateOptions {
  config: SsConfig;
  periods: PeriodStatus[];
  fechaExpedicion: string;
  destinatario?: string;
}

export async function buildCertificatePdf({ config, periods, fechaExpedicion, destinatario }: CertificateOptions) {
  const doc = await PDFDocument.create();
  const page: PDFPage = doc.addPage([612, 792]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await loadLogo(doc);
  const left = 62;
  const width = 612 - left * 2;
  let y = 740;

  if (logo) {
    const scale = 46 / logo.height;
    page.drawImage(logo, { x: left, y: y - 34, width: logo.width * scale, height: 46 });
  }
  page.drawText(config.razon_social, { x: 612 - left - bold.widthOfTextAtSize(config.razon_social, 10), y: y, size: 10, font: bold, color: NAVY });
  const nitText = `NIT ${config.nit}-${config.dv}`;
  page.drawText(nitText, { x: 612 - left - regular.widthOfTextAtSize(nitText, 9), y: y - 13, size: 9, font: regular, color: GRAY });
  const place = [config.direccion, config.ciudad].filter(Boolean).join(" · ");
  page.drawText(place, { x: 612 - left - regular.widthOfTextAtSize(place, 9), y: y - 25, size: 9, font: regular, color: GRAY });
  y -= 52;
  page.drawRectangle({ x: left, y, width, height: 2.5, color: GOLD });
  y -= 34;

  const title = "CERTIFICACIÓN DE PAGO DE APORTES AL SISTEMA DE";
  const title2 = "SEGURIDAD SOCIAL INTEGRAL Y APORTES PARAFISCALES";
  page.drawText(title, { x: (612 - bold.widthOfTextAtSize(title, 12.5)) / 2, y, size: 12.5, font: bold, color: NAVY });
  y -= 16;
  page.drawText(title2, { x: (612 - bold.widthOfTextAtSize(title2, 12.5)) / 2, y, size: 12.5, font: bold, color: NAVY });
  y -= 14;
  const legal = "Artículo 50 de la Ley 789 de 2002 y artículo 9 de la Ley 828 de 2003";
  page.drawText(legal, { x: (612 - regular.widthOfTextAtSize(legal, 9.5)) / 2, y, size: 9.5, font: regular, color: GRAY });
  y -= 30;

  if (destinatario?.trim()) {
    page.drawText("Señores:", { x: left, y, size: 10.5, font: regular, color: NAVY });
    y -= 14;
    page.drawText(destinatario.trim(), { x: left, y, size: 10.5, font: bold, color: NAVY });
    y -= 26;
  }

  const sorted = [...periods].sort((a, b) => a.periodo.localeCompare(b.periodo));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const signer = config.representante_legal?.trim() || "________________________";
  const signerId = config.cedula_representante?.trim() || "____________";
  const body =
    `El suscrito ${signer}, identificado con cédula de ciudadanía No. ${signerId}, en calidad de ${config.cargo_firmante} de ` +
    `${config.razon_social}, NIT ${config.nit}-${config.dv}, certifica que la empresa ha efectuado el pago de los aportes de sus trabajadores ` +
    `al Sistema de Seguridad Social Integral (salud, pensión y riesgos laborales con ${config.arl}) y de los aportes parafiscales a que está obligada, ` +
    `mediante la Planilla Integrada de Liquidación de Aportes (PILA), correspondientes a los últimos ${sorted.length} periodos` +
    (first && last ? ` (${periodLabel(first.periodo).toLowerCase()} a ${periodLabel(last.periodo).toLowerCase()})` : "") +
    ", según el siguiente detalle:";
  for (const line of wrap(body, regular, 10.5, width)) {
    page.drawText(line, { x: left, y, size: 10.5, font: regular, color: NAVY, lineHeight: 14 });
    y -= 15;
  }
  y -= 10;

  // Tabla
  const columns: Array<[string, number]> = [
    ["Periodo", 92],
    ["No. planilla", 92],
    ["Fecha de pago", 82],
    ["Fecha límite", 78],
    ["Trab.", 40],
    ["Valor pagado", width - 92 - 92 - 82 - 78 - 40]
  ];
  page.drawRectangle({ x: left, y: y - 6, width, height: 20, color: NAVY });
  let x = left;
  for (const [label, colWidth] of columns) {
    page.drawText(label, { x: x + 6, y: y, size: 9, font: bold, color: rgb(1, 1, 1) });
    x += colWidth;
  }
  y -= 22;
  let total = 0;
  sorted.forEach((status, index) => {
    const planillas = status.planillas.length ? status.planillas : [null];
    planillas.forEach((planilla) => {
      if (index % 2 === 0) page.drawRectangle({ x: left, y: y - 6, width, height: 18, color: rgb(0.95, 0.96, 0.98) });
      const values = planilla
        ? [periodLabel(status.periodo), planilla.numero_planilla, dateEs(planilla.fecha_pago), dateEs(status.fechaLimite), String(planilla.cotizantes), money(planilla.valor_total)]
        : [periodLabel(status.periodo), "SIN PAGO", "-", dateEs(status.fechaLimite), "-", "-"];
      if (planilla) total += Number(planilla.valor_total);
      let cx = left;
      values.forEach((value, col) => {
        const font = col === 5 ? bold : regular;
        const colWidth = columns[col][1];
        const drawX = col === 5 ? cx + colWidth - 6 - font.widthOfTextAtSize(value, 9) : cx + 6;
        page.drawText(value, { x: drawX, y, size: 9, font, color: planilla ? NAVY : rgb(0.77, 0.2, 0.12) });
        cx += colWidth;
      });
      y -= 18;
    });
  });
  page.drawRectangle({ x: left, y: y + 10, width, height: 0.8, color: GOLD });
  const totalText = `Total pagado: ${money(total)}`;
  page.drawText(totalText, { x: left + width - 6 - bold.widthOfTextAtSize(totalText, 10), y: y - 4, size: 10, font: bold, color: NAVY });
  y -= 28;

  const notes = [
    config.nota_certificado?.trim(),
    "Se adjuntan las planillas de pago generadas por el operador de información Aportes en Línea."
  ].filter(Boolean) as string[];
  for (const note of notes) {
    for (const line of wrap(note, regular, 9.5, width)) {
      page.drawText(line, { x: left, y, size: 9.5, font: regular, color: GRAY });
      y -= 13;
    }
    y -= 4;
  }

  const [ey, em, ed] = fechaExpedicion.split("-").map(Number);
  y -= 8;
  const issued = `Se expide en ${config.ciudad}, a los ${ed} días del mes de ${MONTHS[em - 1]} de ${ey}.`;
  page.drawText(issued, { x: left, y, size: 10.5, font: regular, color: NAVY });

  y = Math.min(y - 70, 170);
  page.drawRectangle({ x: left, y: y + 14, width: 230, height: 0.8, color: NAVY });
  page.drawText(signer, { x: left, y, size: 10.5, font: bold, color: NAVY });
  page.drawText(`C.C. ${signerId}`, { x: left, y: y - 14, size: 9.5, font: regular, color: NAVY });
  page.drawText(`${config.cargo_firmante} · ${config.razon_social}`, { x: left, y: y - 27, size: 9.5, font: regular, color: NAVY });

  const footer = `Generado en app.arenastransporte.com el ${dateEs(fechaExpedicion)}`;
  page.drawText(footer, { x: left, y: 40, size: 8, font: regular, color: GRAY });

  doc.setTitle(`Certificacion aportes seguridad social - ${config.razon_social}`);
  doc.setAuthor(config.razon_social);
  return doc.save();
}

/** Une la certificacion con los PDF de las planillas (en orden). */
export async function buildClientBundle(certificate: Uint8Array, planillaPdfs: Array<{ periodo: string; bytes: Uint8Array }>) {
  const bundle = await PDFDocument.create();
  const append = async (bytes: Uint8Array) => {
    const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = await bundle.copyPages(source, source.getPageIndices());
    pages.forEach((page) => bundle.addPage(page));
  };
  await append(certificate);
  for (const item of [...planillaPdfs].sort((a, b) => a.periodo.localeCompare(b.periodo))) {
    await append(item.bytes);
  }
  bundle.setTitle("Soportes de pago de seguridad social");
  return bundle.save();
}

export function downloadBytes(bytes: Uint8Array | ArrayBuffer, filename: string, type = "application/pdf") {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------------------------------------------------------------------
// Plantilla de cargue de Aportes en Linea (hoja "Liquidaciones")
// ---------------------------------------------------------------------

const AFP_TEMPLATE_NAMES = ["COLFONDOS", "COLPENSIONES", "PORVENIR", "PROTECCION", "SKANDIA"];

function adminName(name: string | null, code: string | null, options: string[]) {
  const candidate = (name || (code ? ADMIN_NAMES[code] : "") || "").toUpperCase();
  if (!candidate) return "NINGUNA";
  return options.find((option) => option === candidate) ?? options.find((option) => option.startsWith(candidate) || candidate.startsWith(option)) ?? candidate;
}

function splitTwo(value: string) {
  const parts = value.trim().split(/\s+/);
  return [parts[0] ?? "", parts.slice(1).join(" ")];
}

export async function exportAportesTemplate(rows: Array<{ worker: SsWorker; estimate: WorkerEstimate }>, smmlv: number) {
  const ExcelJS = (await import("exceljs")).default;
  const response = await fetch("/plantillas/aportes-en-linea-liquidaciones.xlsx");
  if (!response.ok) throw new Error("No se encontro la plantilla de Aportes en Linea.");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.arrayBuffer());
  const sheet = workbook.getWorksheet("Liquidaciones");
  if (!sheet) throw new Error("La plantilla no tiene la hoja Liquidaciones.");

  rows.slice(0, 20).forEach(({ worker, estimate }, index) => {
    const r = 19 + index;
    const set = (column: string, value: string | number) => {
      sheet.getCell(`${column}${r}`).value = value;
    };
    const [primerApellido, segundoApellido] = splitTwo(worker.apellidos);
    const [primerNombre, segundoNombre] = splitTwo(worker.nombres);
    set("A", index + 1);
    set("B", worker.tipo_documento || "CC");
    set("C", worker.documento);
    set("D", primerApellido);
    set("E", segundoApellido);
    set("F", primerNombre);
    set("G", segundoNombre);
    set("H", "ATLANTICO");
    set("I", "BARRANQUILLA");
    if (worker.tipo_cotizante) set("J", worker.tipo_cotizante);
    set("K", "NINGUNO");
    for (const column of ["M", "N", "P", "R", "T", "U", "V", "W", "X", "Z", "AA", "AD", "AG", "AJ", "AM", "AN", "AT", "AV", "AW"]) set(column, "NO");
    const salary = Math.max(Number(worker.ibc_mensual ?? 0), smmlv);
    set("AU", Math.round(salary));
    // Pension
    set("AX", worker.cotiza_pension ? adminName(worker.afp, worker.afp_codigo, AFP_TEMPLATE_NAMES) : "NINGUNA");
    set("AY", worker.cotiza_pension ? estimate.dias : 0);
    // Salud
    set("BK", adminName(worker.eps, worker.eps_codigo, []));
    set("BL", estimate.dias);
    // Riesgos
    set("BV", "ARL SURA");
    set("BW", estimate.dias);
    set("BZ", String(worker.clase_riesgo));
    // Parafiscales (dias CCF)
    set("CD", worker.cotiza_ccf ? estimate.dias : 0);
    set("CR", "NO");
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}
