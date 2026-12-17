/**
 * Informe operativo de cartera
 * Periodo: posterior al corte 31-jul-2026 hasta el 8-ago-2026 (inclusive)
 * Fuente: base de datos en nube. Sin datos de archivos locales.
 *
 *   node src/scripts/reporte-operaciones-al-08-08-2026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const OUT = path.join(__dirname, '../../../Informe_operativo_01-08_agosto_2026.pdf');
const DESDE = '2026-08-01';
const HASTA = '2026-08-08';
/** Día siguiente al corte (exclusivo en SQL) */
const HASTA_EXCL = '2026-08-09';

const C = {
  ink: '#1c1917',
  body: '#292524',
  muted: '#57534e',
  faint: '#a8a29e',
  line: '#d6d3d1',
  soft: '#f5f5f4',
  stripe: '#fafaf9',
  paper: '#fafaf9',
  white: '#ffffff',
  forest: '#1c3d2e',
  forestMid: '#2d5a40',
  sand: '#e7e5e4',
  chart: ['#1c3d2e', '#3f6212', '#854d0e', '#9a3412', '#1e3a5f'],
  chartSoft: ['#d1e7dd', '#e8f0d8', '#fef3c7', '#fed7aa', '#dbeafe'],
};

/** Formato de moneda estable (evita toLocaleString/es-NI roto en PDF o Decimal de driver). */
const num = (n) => {
  if (n == null || n === '') return 0;
  if (typeof n === 'number') return Number.isFinite(n) ? n : 0;
  if (typeof n === 'bigint') return Number(n);
  if (typeof n === 'object' && n !== null && typeof n.toNumber === 'function') {
    const v = n.toNumber();
    return Number.isFinite(v) ? v : 0;
  }
  const raw = typeof n === 'object' && n !== null && typeof n.toString === 'function'
    ? n.toString()
    : String(n);
  const x = Number(String(raw).replace(/,/g, '').replace(/[^\d.-]/g, '').trim());
  return Number.isFinite(x) ? x : 0;
};
const money = (n) => {
  const x = num(n);
  const neg = x < 0;
  const abs = Math.abs(x);
  const [ent, dec] = abs.toFixed(2).split('.');
  const conMiles = ent.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}C$ ${conMiles}.${dec}`;
};
/** Compacto para etiquetas de gráficos (sin decimales innecesarios). */
const moneyK = (n) => {
  const x = num(n);
  if (Math.abs(x) >= 1_000_000) {
    return `C$ ${(x / 1_000_000).toFixed(2)} M`;
  }
  if (Math.abs(x) >= 1000) {
    return `C$ ${(x / 1000).toFixed(1)} mil`;
  }
  return money(x);
};
const pct = (n) => `${(Number(n || 0) * 100).toFixed(0)}%`;
const diaISO = (d) => {
  if (!d) return '—';
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
};
const fmtDiaCorto = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${Number(d)} ${meses[Number(m) - 1]}`;
};
const fmtDiaLargo = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  const meses = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
  ];
  return `${Number(d)} de ${meses[Number(m) - 1]} de ${y}`;
};
const genLocal = () =>
  new Date().toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

async function pagosEnRango(inicio, fin) {
  return query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id,
            COALESCE(pg.registrado_por_admin,0) AS admin,
            c.id AS codigo, c.nombre_completo,
            u.nombre_completo AS cobrador, u.email AS cobrador_email,
            COALESCE(r.nombre,'') AS rol,
            p.estado AS estado_prestamo, p.saldo_pendiente, p.monto_desembolsado
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Roles r ON r.id = u.rol_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago, c.id`,
    [inicio, fin]
  );
}

async function diasConPagos() {
  const rows = await query(
    `SELECT DISTINCT DATE_FORMAT(fecha_pago, '%Y-%m-%d') AS dia
     FROM Pagos
     WHERE deleted_at IS NULL
       AND fecha_pago >= ?
       AND fecha_pago < ?
     ORDER BY dia`,
    [`${DESDE} 00:00:00`, `${HASTA_EXCL} 00:00:00`]
  );
  return rows.map((r) => {
    if (r.dia instanceof Date) return r.dia.toISOString().slice(0, 10);
    return String(r.dia).slice(0, 10);
  });
}

async function cargarDatos() {
  const DIAS = await diasConPagos();
  const porDia = [];
  const pagosAll = [];
  const cierresAll = [];

  for (const dia of DIAS) {
    const { inicio, fin } = rangoDiaLocal(dia);
    const pagos = await pagosEnRango(inicio, fin);
    pagosAll.push(...pagos.map((p) => ({ ...p, dia_op: dia })));

    const byCaja = new Map();
    for (const p of pagos) {
      const key = p.cobrador_id || 'sin';
      if (!byCaja.has(key)) {
        byCaja.set(key, {
          cobrador_id: key,
          cobrador: p.cobrador || key,
          email: p.cobrador_email || '',
          rol: p.rol || '',
          n: 0,
          total: 0,
          n_admin: 0,
        });
      }
      const g = byCaja.get(key);
      g.n += 1;
      g.total += Number(p.monto_pagado);
      if (Number(p.admin) === 1) g.n_admin += 1;
    }

    const cierres = await query(
      `SELECT u.nombre_completo AS cobrador, u.email, COALESCE(r.nombre,'') AS rol,
              cc.monto_efectivo, cc.transacciones, cc.cobrador_id
       FROM Cierre_Caja cc
       LEFT JOIN Usuarios u ON u.id = cc.cobrador_id
       LEFT JOIN Roles r ON r.id = u.rol_id
       WHERE cc.deleted_at IS NULL
         AND DATE(cc.fecha_cierre) = ?
       ORDER BY u.nombre_completo`,
      [dia]
    );
    cierresAll.push(...cierres.map((c) => ({ ...c, dia })));

    // Liquidaciones: último pago del día dejó Pagado o saldo 0
    const liqs = pagos.filter((p) => {
      if (p.estado_prestamo === 'Pagado' || p.estado_prestamo === 'Cerrado por Renovación') {
        // check if this is likely last payment: saldo 0 or Pagado
        return Number(p.saldo_pendiente) <= 0.01 || p.estado_prestamo === 'Pagado' || p.estado_prestamo === 'Cerrado por Renovación';
      }
      return false;
    });

    porDia.push({
      dia,
      n_pagos: pagos.length,
      total: pagos.reduce((s, p) => s + Number(p.monto_pagado), 0),
      mon_admin: pagos.filter((p) => Number(p.admin) === 1).reduce((s, p) => s + Number(p.monto_pagado), 0),
      n_admin: pagos.filter((p) => Number(p.admin) === 1).length,
      porCaja: [...byCaja.values()].sort((a, b) => b.total - a.total),
      cierres,
      pagos,
    });
  }

  // Liquidaciones del periodo (último pago del préstamo en el periodo → estado Pagado)
  const liquidaciones = await query(`
    SELECT c.id AS codigo, c.nombre_completo,
           p.estado, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
           DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d') AS dia_sql,
           pg.monto_pagado AS ultimo_pago, pg.fecha_pago,
           COALESCE(u.nombre_completo, pg.cobrador_id) AS cobrador,
           COALESCE(pg.registrado_por_admin,0) AS admin
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    JOIN Pagos pg ON pg.prestamo_id = p.id AND pg.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Pagado', 'Cerrado por Renovación')
      AND pg.fecha_pago >= '${DESDE} 00:00:00'
      AND pg.fecha_pago < '${HASTA_EXCL} 00:00:00'
      AND pg.id = (
        SELECT pg2.id FROM Pagos pg2
        WHERE pg2.prestamo_id = p.id AND pg2.deleted_at IS NULL
        ORDER BY pg2.fecha_pago DESC, pg2.id DESC LIMIT 1
      )
    ORDER BY pg.fecha_pago, c.id
  `);

  const renovaciones = await query(`
    SELECT r.fecha_renovacion, r.saldo_pendiente_anterior, r.nuevo_desembolso, r.base_nominal,
           r.tasa_aplicada, r.monto_total_a_pagar, r.cuota_semanal, r.efectivo_entregar,
           c.id AS codigo, c.nombre_completo,
           pn.plazo_semanas, pn.saldo_pendiente, pn.tasa_interes_aplicada, pn.fecha_desembolso, pn.estado,
           pn.numero_recibo_fisico,
           (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
            WHERE h.prestamo_id = pn.id AND h.deleted_at IS NULL) AS prorroga
    FROM Renovaciones_Log r
    JOIN Prestamos pn ON pn.id = r.prestamo_nuevo_id
    JOIN Clientes c ON c.id = pn.cliente_id
    WHERE (r.deleted_at IS NULL OR r.deleted_at = 0)
      AND pn.fecha_desembolso >= '${DESDE}'
      AND pn.fecha_desembolso < '${HASTA_EXCL}'
    ORDER BY pn.fecha_desembolso
  `);

  const desembolsos = await query(`
    SELECT c.id AS codigo, c.nombre_completo,
           u.nombre_completo AS cobrador, u.email AS cobrador_email,
           p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
           p.monto_total_pagar, p.saldo_pendiente, p.cuota_semanal_base,
           p.fecha_desembolso, p.numero_recibo_fisico, p.estado,
           CASE WHEN p.renovacion_previa_id IS NOT NULL AND p.renovacion_previa_id <> ''
                THEN 'Renovación' ELSE 'Nuevo' END AS tipo,
           (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
            WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS prorroga
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
      AND p.fecha_desembolso >= '${DESDE}'
      AND p.fecha_desembolso < '${HASTA_EXCL}'
    ORDER BY p.fecha_desembolso, c.id
  `);

  const carteraSnap = await query(`
    SELECT
      COUNT(DISTINCT CASE WHEN p.estado='Activo' THEN p.id END) AS prestamos_activos,
      COALESCE(SUM(CASE WHEN p.estado='Activo' THEN p.saldo_pendiente ELSE 0 END),0) AS cartera_activa,
      COUNT(DISTINCT CASE WHEN p.estado='Activo' THEN p.cliente_id END) AS clientes_activos
    FROM Prestamos p
    WHERE p.deleted_at IS NULL
  `);

  // Totales por caja en todo el periodo (días operativos)
  const porCajaGlobal = new Map();
  for (const p of pagosAll) {
    const key = p.cobrador || p.cobrador_id || '—';
    if (!porCajaGlobal.has(key)) {
      porCajaGlobal.set(key, { cobrador: key, n: 0, total: 0, email: p.cobrador_email });
    }
    const g = porCajaGlobal.get(key);
    g.n += 1;
    g.total += Number(p.monto_pagado);
  }

  return {
    porDia,
    pagosAll,
    cierresAll,
    liquidaciones,
    renovaciones,
    desembolsos,
    carteraSnap: carteraSnap[0] || {},
    porCajaGlobal: [...porCajaGlobal.values()].sort((a, b) => b.total - a.total),
  };
}
/* ──── dibujo PDF ──── */
// PDFKit: lineBreak false en coords absolutas evita hojas en blanco fantasma.

const MARGIN_BOTTOM = 46;

/**
 * Dibuja texto en Y fijo sin que PDFKit abra hojas nuevas
 * (continueOnNewPage al rozar el margen inferior).
 */
function absoluteText(doc, str, x, y, opts = {}) {
  const prev = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  try {
    doc.text(str, x, y, { ...opts, lineBreak: false });
  } finally {
    doc.page.margins.bottom = prev;
  }
}

function feet(doc) {
  const range = doc.bufferedPageRange();
  // Quedarnos en la última página tras escribir pies (evita saltos raros al final)
  let last = range.start;
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    last = i;
    const n = i - range.start + 1;
    if (n === 1) continue;
    doc.save();
    const prevBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = doc.page.height - 28;
    doc.strokeColor(C.line).lineWidth(0.4)
      .moveTo(48, fy - 6)
      .lineTo(doc.page.width - 48, fy - 6)
      .stroke();
    doc.font('Helvetica').fontSize(7).fillColor(C.faint);
    absoluteText(doc, 'CrediCrece  ·  Informe operativo  ·  1 al 8 de agosto de 2026', 48, fy, {
      width: 360,
    });
    absoluteText(doc, String(n), doc.page.width - 70, fy, { width: 22, align: 'right' });
    doc.page.margins.bottom = prevBottom;
    doc.restore();
  }
  doc.switchToPage(last);
}

function topBar(doc, seccion) {
  const w = doc.page.width;
  doc.save();
  doc.rect(0, 0, w, 26).fill(C.forest);
  doc.font('Helvetica-Bold').fontSize(8).fillColor(C.white).text('CREDI CRECE', 48, 9, { lineBreak: false });
  doc.font('Helvetica').fontSize(7).fillColor('#b7d0c4').text(seccion, w - 300, 9, {
    width: 250,
    align: 'right',
    lineBreak: false,
  });
  doc.restore();
  doc.x = 48;
  doc.y = 38;
  doc.fillColor(C.ink);
}

function remaining(doc) {
  return doc.page.height - MARGIN_BOTTOM - doc.y;
}

function need(doc, h, seccion) {
  if (remaining(doc) < h) {
    doc.addPage();
    topBar(doc, seccion || 'Continuación');
  }
}

function h1(doc, t, seccion) {
  need(doc, 26, seccion);
  const y = doc.y;
  doc.font('Times-Bold').fontSize(12).fillColor(C.ink).text(t, 48, y, { width: 516, lineBreak: false });
  doc.strokeColor(C.forest).lineWidth(1).moveTo(48, y + 15).lineTo(140, y + 15).stroke();
  doc.y = y + 22;
}

function h2(doc, t, seccion) {
  need(doc, 16, seccion);
  const y = doc.y;
  doc.font('Times-Bold').fontSize(10).fillColor(C.forestMid).text(t, 48, y, { width: 516, lineBreak: false });
  doc.y = y + 14;
}

function para(doc, t, seccion) {
  need(doc, 28, seccion);
  doc.font('Times-Roman').fontSize(9).fillColor(C.body).text(t, 48, doc.y, {
    width: 516,
    align: 'justify',
    lineGap: 1.5,
  });
  doc.moveDown(0.25);
}

function bullet(doc, t, seccion) {
  need(doc, 14, seccion);
  doc.font('Times-Roman').fontSize(9).fillColor(C.body).text(`·  ${t}`, 56, doc.y, {
    width: 500,
    lineGap: 0.8,
  });
  doc.moveDown(0.08);
}

function kvLine(doc, label, value, seccion) {
  need(doc, 12, seccion);
  const y = doc.y;
  doc.font('Times-Roman').fontSize(8.5).fillColor(C.muted).text(label, 48, y, {
    width: 240,
    lineBreak: false,
  });
  doc.font('Times-Bold').fontSize(8.5).fillColor(C.ink).text(String(value), 290, y, {
    width: 270,
    lineBreak: false,
  });
  doc.y = y + 12;
}

function table(doc, headers, rows, widths, seccion, opts = {}) {
  if (!rows.length) return;
  const x0 = 48;
  const pageW = widths.reduce((a, b) => a + b, 0);
  const rowH = opts.rowH || 12;
  const headH = 13;
  const fs = opts.fs || 7;

  const head = () => {
    let x = x0;
    const y = doc.y;
    doc.rect(x0, y, pageW, headH).fill(C.forest);
    doc.font('Helvetica-Bold').fontSize(fs).fillColor(C.white);
    headers.forEach((h, i) => {
      doc.text(String(h), x + 2, y + 3, {
        width: widths[i] - 4,
        lineBreak: false,
        ellipsis: true,
      });
      x += widths[i];
    });
    doc.y = y + headH;
  };

  need(doc, headH + rowH + 4, seccion);
  head();

  rows.forEach((row, ri) => {
    if (remaining(doc) < rowH + 1) {
      doc.addPage();
      topBar(doc, seccion || 'Continuación');
      head();
    }
    const y = doc.y;
    if (ri % 2 === 0) doc.rect(x0, y, pageW, rowH).fill(C.stripe);
    let x = x0;
    doc.font('Helvetica').fontSize(fs).fillColor(C.ink);
    row.forEach((cell, i) => {
      doc.text(String(cell ?? ''), x + 2, y + 2.5, {
        width: widths[i] - 4,
        lineBreak: false,
        ellipsis: true,
        align: opts.align?.[i] || 'left',
      });
      x += widths[i];
    });
    doc.y = y + rowH;
  });
  doc.strokeColor(C.line).lineWidth(0.3).moveTo(x0, doc.y).lineTo(x0 + pageW, doc.y).stroke();
  doc.y += 6;
}

function chartBarrasDia(doc, series, seccion) {
  need(doc, 128, seccion);
  const x0 = 56;
  const y0 = doc.y + 6;
  const chartW = 470;
  const chartH = 92;
  const max = Math.max(...series.map((s) => num(s.value)), 1);
  const gap = 18;
  const barW = Math.min(52, (chartW - gap * (series.length + 1)) / series.length);

  doc.strokeColor(C.line).lineWidth(0.5);
  doc.moveTo(x0, y0).lineTo(x0, y0 + chartH).lineTo(x0 + chartW, y0 + chartH).stroke();

  for (let i = 1; i <= 3; i++) {
    const yy = y0 + chartH - (chartH * i) / 3;
    doc.strokeColor('#eceae8').lineWidth(0.4).moveTo(x0 + 1, yy).lineTo(x0 + chartW - 2, yy).stroke();
  }

  series.forEach((s, i) => {
    const h = Math.max(2, (num(s.value) / max) * (chartH - 6));
    const x = x0 + gap + i * (barW + gap);
    const y = y0 + chartH - h;
    doc.rect(x, y, barW, h).fill(s.color || C.forest);
    doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.ink).text(moneyK(s.value), x - 6, y - 10, {
      width: barW + 12,
      align: 'center',
      lineBreak: false,
    });
    doc.font('Helvetica').fontSize(7).fillColor(C.muted).text(s.label, x - 2, y0 + chartH + 4, {
      width: barW + 4,
      align: 'center',
      lineBreak: false,
    });
    doc.font('Helvetica').fontSize(6).fillColor(C.faint).text(String(s.n || 0), x - 2, y0 + chartH + 14, {
      width: barW + 4,
      align: 'center',
      lineBreak: false,
    });
  });

  doc.y = y0 + chartH + 28;
}

function chartBarrasHoriz(doc, series, seccion) {
  if (!series.length) return;
  const x0 = 48;
  const labelW = 120;
  const barMaxW = 280;
  const max = Math.max(...series.map((s) => num(s.value)), 1);

  series.forEach((s, i) => {
    need(doc, 20, seccion);
    const y = doc.y;
    const w = (num(s.value) / max) * barMaxW;
    doc.font('Helvetica').fontSize(8).fillColor(C.body).text(s.label, x0, y + 1, {
      width: labelW,
      lineBreak: false,
      ellipsis: true,
    });
    doc.rect(x0 + labelW + 6, y, barMaxW, 11).fill(C.soft);
    doc.rect(x0 + labelW + 6, y, Math.max(3, w), 11).fill(C.chart[i % C.chart.length]);
    doc.font('Helvetica').fontSize(7).fillColor(C.ink).text(money(s.value), x0 + labelW + 14 + barMaxW, y + 1, {
      width: 100,
      lineBreak: false,
    });
    doc.y = y + 18;
  });
  doc.y += 4;
}

function chartTartaDoble(doc, items, seccion) {
  need(doc, 84, seccion);
  const total = items.reduce((s, i) => s + num(i.value), 0) || 1;
  const blockY = doc.y;
  const cx = 110;
  const cy = blockY + 38;
  const R = 34;
  const r = 16;

  let a0 = -Math.PI / 2;
  items.forEach((it) => {
    const ang = (num(it.value) / total) * Math.PI * 2;
    const steps = Math.max(10, Math.floor(ang * 14));
    doc.save();
    doc.moveTo(cx, cy);
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (ang * i) / steps;
      doc.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    }
    doc.closePath().fill(it.color);
    doc.restore();
    a0 += ang;
  });
  doc.circle(cx, cy, r).fill(C.white);
  doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.ink).text(moneyK(total), cx - 22, cy - 4, {
    width: 44,
    align: 'center',
    lineBreak: false,
  });

  items.forEach((it, i) => {
    const px = (num(it.value) / total) * 100;
    const ly = blockY + 8 + i * 18;
    doc.rect(175, ly, 8, 8).fill(it.color);
    doc.font('Helvetica').fontSize(8).fillColor(C.body).text(
      `${it.label}: ${money(it.value)} (${px.toFixed(0)}%)`,
      190,
      ly,
      { width: 340, lineBreak: false }
    );
  });
  doc.y = blockY + 82;
}

async function main() {
  const data = await cargarDatos();
  const totPagos = data.porDia.reduce((s, d) => s + d.total, 0);
  const nPagos = data.porDia.reduce((s, d) => s + d.n_pagos, 0);
  const totAdmin = data.porDia.reduce((s, d) => s + d.mon_admin, 0);
  const nAdmin = data.porDia.reduce((s, d) => s + d.n_admin, 0);
  const totCierres = data.cierresAll.reduce((s, c) => s + num(c.monto_efectivo), 0);
  const nuevos = data.desembolsos.filter((d) => d.tipo === 'Nuevo');
  const totDesembNuevos = nuevos.reduce((s, d) => s + num(d.monto_desembolsado), 0);
  const totDesembRenovEf = data.renovaciones.reduce(
    (s, r) => s + num(r.efectivo_entregar != null ? r.efectivo_entregar : r.nuevo_desembolso || 0),
    0
  );
  const totLiq = data.liquidaciones.reduce((s, r) => s + num(r.ultimo_pago), 0);
  const carteraVal = num(data.carteraSnap.cartera_activa);

  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: 40, bottom: 46, left: 48, right: 48 },
    bufferPages: true,
    autoFirstPage: true,
    info: {
      Title: 'Informe operativo — 1 al 8 de agosto de 2026',
      Author: 'CrediCrece',
      Subject: 'Operaciones posteriores al corte de cartera del 31 de julio (corte al 8 de agosto)',
    },
  });
  const stream = fs.createWriteStream(OUT);
  doc.pipe(stream);

  const W = doc.page.width;
  const H = doc.page.height;

  // ════ PORTADA A COLOR ════
  // Márgenes a 0 en portada: evita hojas blancas de PDFKit al dibujar cerca del borde.
  const _m = { ...doc.page.margins };
  doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };

  doc.rect(0, 0, W, H).fill(C.forest);
  doc.rect(0, H - 110, W, 110).fill(C.forestMid);
  doc.rect(0, H - 114, W, 4).fill('#c4a35a');
  doc.rect(0, 0, 14, H).fill('#142e22');

  doc.font('Helvetica').fontSize(9).fillColor('#a8c4b5');
  absoluteText(doc, 'OPERACIONES  ·  ESTELÍ', 48, 68);
  doc.font('Times-Bold').fontSize(32).fillColor(C.white);
  absoluteText(doc, 'CrediCrece', 48, 90);
  doc.font('Times-Italic').fontSize(12).fillColor('#c4a35a');
  absoluteText(doc, 'Creciendo Juntos', 48, 128);

  doc.strokeColor('#c4a35a').lineWidth(1.4).moveTo(48, 152).lineTo(210, 152).stroke();

  doc.font('Times-Bold').fontSize(18).fillColor(C.white);
  absoluteText(doc, 'Informe operativo de cartera', 48, 172);
  doc.font('Times-Roman').fontSize(11).fillColor('#d1e7dd');
  absoluteText(doc, 'Periodo posterior al corte del 31 de julio de 2026', 48, 200);
  doc.font('Times-Roman').fontSize(11).fillColor('#c4a35a');
  absoluteText(doc, `${fmtDiaLargo(DESDE)}  —  ${fmtDiaLargo(HASTA)}`, 48, 222);

  const coverStats = [
    { l: 'Recaudado', v: money(totPagos) },
    { l: 'Cobros', v: String(nPagos) },
    { l: 'Cierres de caja', v: String(data.cierresAll.length) },
    { l: 'Cartera activa', v: money(carteraVal) },
  ];
  coverStats.forEach((st, i) => {
    const x = 48 + (i % 2) * 252;
    const y = 270 + Math.floor(i / 2) * 64;
    doc.roundedRect(x, y, 236, 54, 4).fill('#142e22');
    doc.font('Helvetica').fontSize(8).fillColor('#a8c4b5');
    absoluteText(doc, st.l, x + 14, y + 12);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.white);
    absoluteText(doc, st.v, x + 14, y + 28, { width: 208 });
  });

  doc.font('Helvetica').fontSize(8).fillColor('#a8c4b5');
  absoluteText(
    doc,
    `Elaborado el ${genLocal()}  ·  Datos del sistema en producción  ·  Solo lectura`,
    48,
    H - 42,
    { width: 500 }
  );

  doc.page.margins = _m;
  doc.x = 48;
  doc.y = 40;

  // ════ 1 RESUMEN ════
  doc.addPage();
  topBar(doc, '1. Resumen ejecutivo');
  const S1 = '1. Resumen ejecutivo';

  h1(doc, '1. Resumen ejecutivo', S1);
  para(
    doc,
    'Este informe resume la operación registrada en el sistema entre el 1 y el 8 de agosto de 2026, esto es, los días siguientes al corte de cartera del 31 de julio hasta el cierre operativo del 8 de agosto. Incluye cobros, cierres de caja, liquidaciones, desembolsos de créditos nuevos y renovaciones (pago real del saldo anterior descontado del efectivo del recibo).',
    S1
  );

  h2(doc, 'Cifras del periodo', S1);
  const kpis = [
    ['Total recaudado', money(totPagos)],
    ['Número de cobros', String(nPagos)],
    ['Recaudo en caja del administrador', money(totAdmin)],
    ['Cobros del administrador', String(nAdmin)],
    ['Cierres de caja emitidos', `${data.cierresAll.length}  ·  ${money(totCierres)}`],
    ['Créditos liquidados', `${data.liquidaciones.length}  ·  último abono ${money(totLiq)}`],
    ['Desembolsos (créditos nuevos)', `${nuevos.length}  ·  ${money(totDesembNuevos)}`],
    ['Renovaciones (modelo descuento saldo)', `${data.renovaciones.length}  ·  efectivo ${money(totDesembRenovEf)}`],
    [
      'Cartera activa al cierre del informe',
      `${money(carteraVal)}  ·  ${data.carteraSnap.prestamos_activos} préstamos`,
    ],
  ];
  kpis.forEach(([a, b]) => kvLine(doc, a, b, S1));
  doc.y += 6;

  h2(doc, 'Recaudo por día de operación', S1);
  chartBarrasDia(
    doc,
    data.porDia.map((d, i) => ({
      label: fmtDiaCorto(d.dia),
      value: d.total,
      n: d.n_pagos,
      color: C.chart[i % C.chart.length],
    })),
    S1
  );

  h2(doc, 'Tabla de cobro diario', S1);
  table(
    doc,
    ['Día', 'Cobros', 'Recaudado', 'Admin (cobros)', 'Monto admin', '% admin'],
    data.porDia.map((d) => {
      const p = d.total > 0 ? `${((d.mon_admin / d.total) * 100).toFixed(0)}%` : '—';
      return [fmtDiaLargo(d.dia), String(d.n_pagos), money(d.total), String(d.n_admin), money(d.mon_admin), p];
    }),
    [130, 50, 95, 80, 90, 55],
    S1,
    { align: ['left', 'right', 'right', 'right', 'right', 'right'] }
  );
  need(doc, 14, S1);
  doc.font('Times-Bold').fontSize(9).fillColor(C.forest).text(
    `Total  ·  ${nPagos} cobros  ·  ${money(totPagos)}`,
    48,
    doc.y,
    { lineBreak: false }
  );
  doc.y += 14;

  h2(doc, 'Composición del recaudo del periodo', S1);
  chartTartaDoble(
    doc,
    [
      { label: 'Caja de cobradores / campo', value: totPagos - totAdmin, color: C.forest },
      { label: 'Caja del administrador', value: totAdmin, color: '#854d0e' },
    ],
    S1
  );

  h2(doc, 'Línea de trabajo del periodo', S1);
  bullet(doc, '31 de julio — Corte de cartera: saldos de referencia con los que se abre el periodo de este informe.', S1);
  bullet(doc, '1 de agosto — Primer día de cobro post-corte.', S1);
  bullet(doc, '2 de agosto — Sin actividad de cobro registrada en el sistema.', S1);
  bullet(doc, '3–5 de agosto — Operación de campo y admin; liquidaciones, créditos nuevos y renovaciones.', S1);
  bullet(doc, '6 de agosto — Cobros del form, renovaciones con recibos físicos y un crédito nuevo (carga a nube).', S1);
  bullet(doc, '7 de agosto — Cobros, 6 renovaciones y 4 créditos nuevos (códigos 273–276).', S1);
  bullet(doc, '8 de agosto — Cobros, 2 renovaciones y 1 crédito nuevo (código 277). Corte de este informe.', S1);

  // ════ 2 CIERRES Y CAJAS ════
  doc.addPage();
  topBar(doc, '2. Cajas y cierres');
  const S2 = '2. Cajas y cierres';

  h1(doc, '2. Cajas y cierres', S2);
  para(
    doc,
    'El recaudo se asigna a la caja de quien cobra. El administrador, en ruta de campo, abona a su propia caja. Cada cierre de caja consolida los cobros de ese día para esa caja.',
    S2
  );

  h2(doc, 'Recaudo acumulado por caja (1 al 8 de agosto)', S2);
  chartBarrasHoriz(
    doc,
    data.porCajaGlobal.map((g) => ({
      label: (g.cobrador || '').slice(0, 22),
      value: g.total,
    })),
    S2
  );

  table(
    doc,
    ['Caja', 'Cobros', 'Total periodo'],
    data.porCajaGlobal.map((g) => [(g.cobrador || '').slice(0, 28), String(g.n), money(g.total)]),
    [200, 80, 120],
    S2
  );

  h2(doc, 'Cierres registrados', S2);
  table(
    doc,
    ['Día', 'Caja', 'Cargo', 'Monto', 'Tx'],
    data.cierresAll.map((c) => [
      fmtDiaCorto(c.dia),
      (c.cobrador || '—').slice(0, 22),
      (c.rol || '—').slice(0, 10),
      money(c.monto_efectivo),
      String(c.transacciones),
    ]),
    [60, 140, 70, 100, 40],
    S2
  );
  need(doc, 14, S2);
  doc.font('Times-Bold').fontSize(9).fillColor(C.forest).text(`Suma de cierres: ${money(totCierres)}`, 48, doc.y, {
    lineBreak: false,
  });
  doc.y += 14;

  h2(doc, 'Cruce: recaudo del día frente al cierre', S2);
  const cruce = [];
  for (const d of data.porDia) {
    for (const caja of d.porCaja) {
      const c = d.cierres.find(
        (x) => x.cobrador_id === caja.cobrador_id || x.email === caja.email || x.cobrador === caja.cobrador
      );
      const monC = c ? num(c.monto_efectivo) : null;
      const ok = monC != null && Math.abs(monC - caja.total) < 0.05;
      cruce.push([
        fmtDiaCorto(d.dia),
        (caja.cobrador || '').slice(0, 18),
        money(caja.total),
        String(caja.n),
        monC == null ? '—' : money(monC),
        ok ? 'Cuadra' : monC == null ? 'Sin cierre' : 'Revisar',
      ]);
    }
  }
  table(doc, ['Día', 'Caja', 'Pagos', 'Tx', 'Cierre', 'Estado'], cruce, [55, 110, 90, 40, 90, 60], S2);

  // ════ 3 LIQUIDACIONES Y DESEMBOLSOS ════
  doc.addPage();
  topBar(doc, '3. Liquidaciones y colocación');
  const S3 = '3. Liquidaciones y colocación';

  h1(doc, '3. Liquidaciones y colocación', S3);
  para(
    doc,
    'Una liquidación cierra el crédito al llevar el saldo a cero. La colocación del periodo incluye créditos nuevos y renovaciones con descuento de saldo: el cobro del saldo pendiente del crédito anterior cuenta como recaudo real del día y el efectivo en mano es el monto del recibo menos ese saldo.',
    S3
  );

  h2(doc, `Liquidaciones (${data.liquidaciones.length})`, S3);
  if (data.liquidaciones.length) {
    table(
      doc,
      ['Cliente', 'Código', 'Último abono', 'Estado', 'Cobró'],
      data.liquidaciones.map((p) => [
        (p.nombre_completo || '').slice(0, 24),
        p.codigo,
        money(p.ultimo_pago),
        (p.estado || '').slice(0, 14),
        (p.cobrador || '').slice(0, 14),
      ]),
      [140, 50, 85, 80, 90],
      S3
    );
  } else {
    para(doc, 'No se registraron liquidaciones en el periodo.', S3);
  }

  h2(doc, 'Renovaciones (descuento de saldo)', S3);
  if (!data.renovaciones.length) {
    para(doc, 'Ninguna en el periodo.', S3);
  } else {
    for (const r of data.renovaciones) {
      need(doc, 58, S3);
      const y = doc.y;
      const efectivo = num(r.efectivo_entregar != null ? r.efectivo_entregar : num(r.nuevo_desembolso) - num(r.saldo_pendiente_anterior));
      doc.rect(48, y, 516, 52).strokeColor(C.line).lineWidth(0.6).stroke();
      doc.font('Times-Bold').fontSize(9.5).fillColor(C.ink).text(`${r.codigo}  ·  ${r.nombre_completo}`, 56, y + 6, {
        width: 500,
        lineBreak: false,
      });
      doc.font('Times-Roman').fontSize(8).fillColor(C.body).text(
        `Recibo ${money(r.nuevo_desembolso || r.base_nominal)}  −  Saldo cobrado ${money(r.saldo_pendiente_anterior)}  =  Efectivo mano ${money(efectivo)}  ·  Rec. ${r.numero_recibo_fisico || '—'}`,
        56,
        y + 22,
        { width: 500, lineBreak: false }
      );
      doc.font('Times-Roman').fontSize(8).fillColor(C.body).text(
        `Total a pagar ${money(r.monto_total_a_pagar)}  ·  Tasa ${pct(r.tasa_aplicada || r.tasa_interes_aplicada)}  ·  Plazo ${r.plazo_semanas} sem.  ·  Prórroga ${r.prorroga || 0}  ·  ${fmtDiaLargo(diaISO(r.fecha_desembolso))}`,
        56,
        y + 36,
        { width: 500, lineBreak: false }
      );
      doc.y = y + 58;
    }
  }

  h2(doc, `Créditos nuevos (${nuevos.length})`, S3);
  if (nuevos.length) {
    table(
      doc,
      ['Código', 'Cliente', 'Desemb.', 'Total', 'Tasa', 'Plazo', 'Prór', 'Fecha'],
      nuevos.map((p) => [
        p.codigo,
        (p.nombre_completo || '').slice(0, 18),
        money(p.monto_desembolsado),
        money(p.monto_total_pagar),
        pct(p.tasa_interes_aplicada),
        String(p.plazo_semanas),
        String(p.prorroga || 0),
        fmtDiaCorto(diaISO(p.fecha_desembolso)),
      ]),
      [48, 100, 70, 70, 40, 40, 35, 55],
      S3
    );
    need(doc, 14, S3);
    doc.font('Times-Bold').fontSize(9).fillColor(C.forest).text(
      `Suma desembolsos nuevos: ${money(totDesembNuevos)}`,
      48,
      doc.y,
      { lineBreak: false }
    );
    doc.y += 14;
  }

  h2(doc, 'Colocación del periodo (desembolso en efectivo)', S3);
  chartBarrasHoriz(
    doc,
    [
      { label: 'Créditos nuevos', value: totDesembNuevos },
      { label: 'Efectivo neto en renovación', value: totDesembRenovEf },
    ],
    S3
  );
  para(
    doc,
    `Efectivo colocado en el periodo: ${money(totDesembNuevos + totDesembRenovEf)} (desembolsos de créditos nuevos más el efectivo en mano de renovaciones; el saldo cerrado en renovación cuenta como cobro del día, no como salida de caja adicional).`,
    S3
  );

  // ════ 4 DETALLE DÍAS (compacto, sin forzar página por día) ════
  doc.addPage();
  topBar(doc, '4. Detalle por día');
  const S4 = '4. Detalle por día';
  h1(doc, '4. Operación diaria (detalle de cobros)', S4);
  para(
    doc,
    'A continuación se resume cada día operativo: por caja, cierres y el listado de cobros (hasta 40 filas por día).',
    S4
  );

  for (const d of data.porDia) {
    // ~80 mínimo para título + mini tablas; no forzar hoja nueva en cada día
    need(doc, 90, S4);
    h2(doc, `${fmtDiaLargo(d.dia)}  ·  ${d.n_pagos} cobros  ·  ${money(d.total)}`, S4);

    table(
      doc,
      ['Caja', 'Cobros', 'Monto'],
      d.porCaja.map((c) => [(c.cobrador || '').slice(0, 28), String(c.n), money(c.total)]),
      [220, 70, 110],
      S4
    );

    if (d.cierres.length) {
      table(
        doc,
        ['Cierre', 'Monto', 'Tx'],
        d.cierres.map((c) => [(c.cobrador || '').slice(0, 28), money(c.monto_efectivo), String(c.transacciones)]),
        [220, 110, 50],
        S4
      );
    }

    const filas = d.pagos.slice(0, 40);
    table(
      doc,
      ['Código', 'Cliente', 'Pago', 'Caja', 'Adm'],
      filas.map((p) => [
        p.codigo,
        (p.nombre_completo || '').slice(0, 22),
        money(p.monto_pagado),
        (p.cobrador || '').slice(0, 14),
        Number(p.admin) === 1 ? 'Sí' : 'No',
      ]),
      [50, 150, 80, 100, 40],
      S4
    );
    if (d.pagos.length > 40) {
      para(doc, `… y ${d.pagos.length - 40} cobros adicionales ese día (detalle completo en el sistema).`, S4);
    }
  }

  // ════ 5 CIERRE ════
  doc.addPage();
  topBar(doc, '5. Cierre');
  const S5 = '5. Cierre';

  h1(doc, '5. Cierre del periodo', S5);
  para(
    doc,
    `Desde el corte del 31 de julio hasta el 8 de agosto se registraron ${nPagos} cobros por ${money(totPagos)}. De ese total, ${money(totAdmin)} correspondió a la caja del administrador (${nAdmin} operaciones).`,
    S5
  );
  para(
    doc,
    `Se emitieron ${data.cierresAll.length} cierres de caja por un monto conjunto de ${money(totCierres)}, alineados con el recaudo de cada día y cada caja.`,
    S5
  );
  para(
    doc,
    `Se liquidaron ${data.liquidaciones.length} créditos (incluye cierres por renovación). Se colocaron ${nuevos.length} créditos nuevos (${money(totDesembNuevos)}) y ${data.renovaciones.length} renovación(es) (efectivo en mano ${money(totDesembRenovEf)}).`,
    S5
  );
  para(
    doc,
    `La cartera activa al momento de este informe asciende a ${money(carteraVal)} en ${data.carteraSnap.prestamos_activos} préstamos activos (${data.carteraSnap.clientes_activos || '—'} clientes).`,
    S5
  );

  h2(doc, 'Lectura rápida por día', S5);
  data.porDia.forEach((d) => {
    bullet(
      doc,
      `${fmtDiaCorto(d.dia)}: ${d.n_pagos} cobros, ${money(d.total)}; ${d.cierres.length} cierre(s).`,
      S5
    );
  });

  need(doc, 50, S5);
  doc.y += 8;
  doc.strokeColor(C.line).lineWidth(0.4).moveTo(48, doc.y).lineTo(W - 48, doc.y).stroke();
  doc.y += 10;
  doc.font('Times-Italic').fontSize(8).fillColor(C.faint).text(
    'Informe de consulta interna. Las cifras se tomaron del sistema al momento de la generación. No sustituye libros contables ni actas de cierre firmadas.',
    48,
    doc.y,
    { width: 516 }
  );
  doc.moveDown(0.8);
  doc.font('Times-Roman').fontSize(9).fillColor(C.muted).text('Fin del informe.', 48, doc.y, {
    width: 516,
    align: 'center',
    lineBreak: false,
  });

  feet(doc);
  doc.end();
  await new Promise((resolve, reject) => {
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        pdf: OUT,
        nPagos,
        totPagos,
        totAdmin,
        cierres: data.cierresAll.length,
        liquidaciones: data.liquidaciones.length,
        nuevos: nuevos.length,
        renov: data.renovaciones.length,
        cartera: carteraVal,
        carteraFmt: money(carteraVal),
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});
