/**
 * Reporte de cierres de caja para contabilidad (post carga inicial 31-jul-2026).
 * Por mes: detalle diario por cobrador + resumen mensual (recaudo vs cierre).
 *
 *   node src/scripts/reporte-cierres-contabilidad.js
 *   node src/scripts/reporte-cierres-contabilidad.js --desde 2026-08-01 --hasta 2026-08-31
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO, toFechaISO } = require('../utils/zonaHoraria');

const CORTE_CARGA = '2026-07-31';
const DESDE_DEFAULT = '2026-08-01';
const TOL = 1.01;
const COBS = [
  { id: 'COB-mq879bqw', corto: 'Vielka', label: 'Vielka (Cobrador 1)' },
  { id: 'COB-mq879qxc', corto: 'Álvaro', label: 'Álvaro (Cobrador 2)' },
];

const C = {
  ink: '#1c1917',
  body: '#292524',
  muted: '#57534e',
  faint: '#a8a29e',
  line: '#d6d3d1',
  stripe: '#fafaf9',
  forest: '#1c3d2e',
  white: '#ffffff',
  warn: '#9a3412',
  ok: '#166534',
};

const num = (n) => {
  const x = Number(String(n ?? 0).replace(/,/g, ''));
  return Number.isFinite(x) ? x : 0;
};
const money = (n) => {
  const x = num(n);
  const neg = x < 0;
  const abs = Math.abs(x);
  const [ent, dec] = abs.toFixed(2).split('.');
  return `${neg ? '-' : ''}C$ ${ent.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`;
};
const mesNombre = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  const meses = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
  ];
  return `${meses[m - 1]} ${y}`;
};
const fmtDia = (iso) => {
  const [y, m, d] = iso.split('-');
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const wd = new Date(`${iso}T12:00:00`).getDay();
  const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  return `${dias[wd]} ${Number(d)} ${meses[Number(m) - 1]}`;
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

function parseArgs() {
  const args = process.argv.slice(2);
  let desde = DESDE_DEFAULT;
  let hasta = hoyISO();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--desde' && args[i + 1]) desde = toFechaISO(args[++i]);
    if (args[i] === '--hasta' && args[i + 1]) hasta = toFechaISO(args[++i]);
  }
  return { desde, hasta };
}

function listarDias(desde, hasta) {
  const out = [];
  const [y0, m0, d0] = desde.split('-').map(Number);
  const [y1, m1, d1] = hasta.split('-').map(Number);
  const cur = new Date(Date.UTC(y0, m0 - 1, d0));
  const end = new Date(Date.UTC(y1, m1 - 1, d1));
  while (cur <= end) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

async function cargarDia(dia) {
  const { inicio, fin } = rangoDiaLocal(dia);
  const fila = { dia, cobradores: {}, total: { tx: 0, recaudo: 0, cierre: 0 }, calza: true, activo: false };

  for (const cob of COBS) {
    const [rec] = await query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS monto
       FROM Pagos WHERE deleted_at IS NULL AND cobrador_id = ?
         AND fecha_pago >= ? AND fecha_pago < ?`,
      [cob.id, inicio, fin]
    );
    const [cierre] = await query(
      `SELECT monto_efectivo, transacciones FROM Cierre_Caja
       WHERE deleted_at IS NULL AND cobrador_id = ? AND DATE(fecha_cierre) = ?
       ORDER BY updated_at DESC LIMIT 1`,
      [cob.id, dia]
    );
    const tx = Number(rec.n || 0);
    const recaudo = num(rec.monto);
    const cierreM = cierre ? num(cierre.monto_efectivo) : 0;
    const cierreTx = cierre ? Number(cierre.transacciones || 0) : 0;
    const tieneCierre = !!cierre;
    const ok =
      tx === 0
        ? !tieneCierre
        : tieneCierre && Math.abs(recaudo - cierreM) <= TOL && cierreTx === tx;

    fila.cobradores[cob.id] = {
      label: cob.label,
      corto: cob.corto,
      tx,
      recaudo,
      cierre: cierreM,
      cierre_tx: cierreTx,
      tiene_cierre: tieneCierre,
      calza: ok,
    };
    if (tx > 0) fila.activo = true;
    if (tx > 0 && !ok) fila.calza = false;
    fila.total.tx += tx;
    fila.total.recaudo += recaudo;
    fila.total.cierre += cierreM;
  }
  if (fila.activo) {
    const sumCierre = COBS.reduce((s, c) => s + fila.cobradores[c.id].cierre, 0);
    if (Math.abs(fila.total.recaudo - sumCierre) > TOL) fila.calza = false;
  }
  return fila;
}

function agruparPorMes(dias) {
  const meses = new Map();
  for (const d of dias) {
    const ym = d.dia.slice(0, 7);
    if (!meses.has(ym)) meses.set(ym, []);
    meses.get(ym).push(d);
  }
  return [...meses.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function resumenMes(filas) {
  const activas = filas.filter((f) => f.activo);
  const res = {
    dias_activos: activas.length,
    dias_calzan: activas.filter((f) => f.calza).length,
    dias_descuadre: activas.filter((f) => !f.calza).length,
    cobradores: {},
    total: { tx: 0, recaudo: 0, cierre: 0 },
  };
  for (const cob of COBS) {
    res.cobradores[cob.id] = { corto: cob.corto, label: cob.label, tx: 0, recaudo: 0, cierre: 0, dias: 0 };
  }
  for (const f of activas) {
    res.total.tx += f.total.tx;
    res.total.recaudo += f.total.recaudo;
    res.total.cierre += f.total.cierre;
    for (const cob of COBS) {
      const c = f.cobradores[cob.id];
      if (c.tx > 0) {
        const r = res.cobradores[cob.id];
        r.tx += c.tx;
        r.recaudo += c.recaudo;
        r.cierre += c.cierre;
        r.dias += 1;
      }
    }
  }
  return res;
}

/* ─── PDF ─── */
const MARGIN_BOTTOM = 50;

function absoluteText(doc, str, x, y, opts = {}) {
  const prev = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  try {
    doc.text(str, x, y, { ...opts, lineBreak: false });
  } finally {
    doc.page.margins.bottom = prev;
  }
}

function topBar(doc, seccion) {
  const w = doc.page.width;
  doc.save();
  doc.rect(0, 0, w, 26).fill(C.forest);
  doc.font('Helvetica-Bold').fontSize(8).fillColor(C.white).text('CREDI CRECE · Cierres contabilidad', 48, 9, {
    lineBreak: false,
  });
  doc.font('Helvetica').fontSize(7).fillColor('#b7d0c4').text(seccion, w - 280, 9, {
    width: 230,
    align: 'right',
    lineBreak: false,
  });
  doc.restore();
  doc.x = 48;
  doc.y = 38;
}

function remaining(doc) {
  return doc.page.height - MARGIN_BOTTOM - doc.y;
}

function need(doc, h, seccion) {
  if (remaining(doc) < h) {
    doc.addPage();
    topBar(doc, seccion);
  }
}

function h1(doc, t, seccion) {
  need(doc, 28, seccion);
  const y = doc.y;
  doc.font('Helvetica-Bold').fontSize(13).fillColor(C.ink).text(t, 48, y, { width: 516, lineBreak: false });
  doc.strokeColor(C.forest).lineWidth(1).moveTo(48, y + 16).lineTo(200, y + 16).stroke();
  doc.y = y + 24;
}

function h2(doc, t, seccion) {
  need(doc, 18, seccion);
  const y = doc.y;
  doc.font('Helvetica-Bold').fontSize(10).fillColor(C.forest).text(t, 48, y, { width: 516, lineBreak: false });
  doc.y = y + 14;
}

function para(doc, t, seccion) {
  need(doc, 24, seccion);
  doc.font('Helvetica').fontSize(8.5).fillColor(C.body).text(t, 48, doc.y, { width: 516, lineGap: 1.2 });
  doc.moveDown(0.3);
}

function table(doc, headers, rows, widths, seccion, opts = {}) {
  if (!rows.length) return;
  const x0 = 48;
  const pageW = widths.reduce((a, b) => a + b, 0);
  const rowH = opts.rowH || 11;
  const headH = 12;
  const fs = opts.fs || 6.5;

  const head = () => {
    let x = x0;
    const y = doc.y;
    doc.rect(x0, y, pageW, headH).fill(C.forest);
    doc.font('Helvetica-Bold').fontSize(fs).fillColor(C.white);
    headers.forEach((h, i) => {
      doc.text(String(h), x + 2, y + 2.5, { width: widths[i] - 4, lineBreak: false, ellipsis: true });
      x += widths[i];
    });
    doc.y = y + headH;
  };

  need(doc, headH + rowH + 4, seccion);
  head();

  rows.forEach((row, ri) => {
    if (remaining(doc) < rowH + 1) {
      doc.addPage();
      topBar(doc, seccion);
      head();
    }
    const y = doc.y;
    if (ri % 2 === 0) doc.rect(x0, y, pageW, rowH).fill(C.stripe);
    let x = x0;
    const isWarn = row._warn;
    doc.font('Helvetica').fontSize(fs).fillColor(isWarn ? C.warn : C.ink);
    row.cells.forEach((cell, i) => {
      doc.text(String(cell ?? ''), x + 2, y + 2, {
        width: widths[i] - 4,
        lineBreak: false,
        ellipsis: true,
        align: opts.align?.[i] || (i === 0 ? 'left' : 'right'),
      });
      x += widths[i];
    });
    doc.y = y + rowH;
  });
  doc.strokeColor(C.line).lineWidth(0.3).moveTo(x0, doc.y).lineTo(x0 + pageW, doc.y).stroke();
  doc.y += 8;
}

function feet(doc, titulo) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    if (i === range.start) continue;
    const fy = doc.page.height - 28;
    doc.strokeColor(C.line).lineWidth(0.4).moveTo(48, fy - 6).lineTo(doc.page.width - 48, fy - 6).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(C.faint);
    absoluteText(doc, titulo, 48, fy, { width: 400 });
    absoluteText(doc, String(i - range.start + 1), doc.page.width - 60, fy, { width: 20, align: 'right' });
  }
  doc.switchToPage(range.start + range.count - 1);
}

function generarPDF({ desde, hasta, meses, globalRes }) {
  const outName =
    meses.length === 1
      ? `Reporte_cierres_contabilidad_${meses[0][0].replace('-', '_')}.pdf`
      : `Reporte_cierres_contabilidad_${desde}_a_${hasta}.pdf`;
  const OUT = path.join(__dirname, '../../../', outName);
  const doc = new PDFDocument({ size: 'LETTER', margin: 48, bufferPages: true });
  const stream = fs.createWriteStream(OUT);
  doc.pipe(stream);

  // Portada
  doc.rect(0, 0, doc.page.width, 120).fill(C.forest);
  doc.font('Helvetica-Bold').fontSize(22).fillColor(C.white).text('Reporte de cierres', 48, 42, { lineBreak: false });
  doc.font('Helvetica').fontSize(11).fillColor('#c5ddd0').text('Conciliación contabilidad · recaudo vs cierre de caja', 48, 72, {
    lineBreak: false,
  });
  doc.y = 140;
  doc.fillColor(C.ink);
  para(
    doc,
    `Periodo operativo posterior a la carga inicial del ${fmtDia(CORTE_CARGA).replace(/^\w+ /, '')} de julio de 2026. ` +
      `Incluye recaudo registrado en pagos y cierres de caja por cobrador, con total diario y resumen mensual.`,
    'Portada'
  );
  kv(doc, 'Desde', fmtDia(desde).replace(/^\w+ /, ''), 'Portada');
  kv(doc, 'Hasta', fmtDia(hasta).replace(/^\w+ /, ''), 'Portada');
  kv(doc, 'Generado', genLocal(), 'Portada');
  kv(doc, 'Meses incluidos', String(meses.length), 'Portada');

  h2(doc, 'Resumen general del periodo', 'Portada');
  table(
    doc,
    ['Concepto', 'Tx', 'Recaudo', 'Cierre', 'Días'],
    [
      ...COBS.map((c) => {
        const g = globalRes.cobradores[c.id];
        return {
          cells: [g.label, g.tx, money(g.recaudo), money(g.cierre), g.dias],
        };
      }),
      {
        cells: ['TOTAL', globalRes.total.tx, money(globalRes.total.recaudo), money(globalRes.total.cierre), globalRes.dias_activos],
        _warn: false,
      },
    ],
    [150, 36, 78, 78, 40],
    'Portada',
    { align: ['left', 'right', 'right', 'right', 'right'] }
  );
  para(
    doc,
    `Días con cobro: ${globalRes.dias_activos}. Días cuadrados (recaudo = cierre por cobrador): ${globalRes.dias_calzan}.` +
      (globalRes.dias_descuadre ? ` Días con diferencia: ${globalRes.dias_descuadre}.` : ' Todos los días activos cuadran.'),
    'Portada'
  );

  for (const [ym, filas] of meses) {
    doc.addPage();
    const sec = mesNombre(ym);
    topBar(doc, sec);
    h1(doc, `Cierres — ${sec}`, sec);
    const res = resumenMes(filas);

    h2(doc, 'Resumen del mes', sec);
    table(
      doc,
      ['Cobrador', 'Días', 'Tx', 'Recaudo', 'Cierre', 'Δ'],
      [
        ...COBS.map((c) => {
          const g = res.cobradores[c.id];
          const delta = g.recaudo - g.cierre;
          return {
            cells: [g.corto, g.dias, g.tx, money(g.recaudo), money(g.cierre), Math.abs(delta) <= TOL ? '—' : money(delta)],
            _warn: Math.abs(delta) > TOL,
          };
        }),
        {
          cells: [
            'TOTAL',
            res.dias_activos,
            res.total.tx,
            money(res.total.recaudo),
            money(res.total.cierre),
            Math.abs(res.total.recaudo - res.total.cierre) <= TOL ? '—' : money(res.total.recaudo - res.total.cierre),
          ],
        },
      ],
      [72, 32, 36, 82, 82, 52],
      sec,
      { align: ['left', 'right', 'right', 'right', 'right', 'right'] }
    );

    h2(doc, 'Detalle diario', sec);
    const activas = filas.filter((f) => f.activo);
    table(
      doc,
      ['Fecha', 'V.Tx', 'V.Rec.', 'V.Cierre', 'Á.Tx', 'Á.Rec.', 'Á.Cierre', 'Total', 'OK'],
      activas.map((f) => {
        const v = f.cobradores[COBS[0].id];
        const a = f.cobradores[COBS[1].id];
        return {
          cells: [
            fmtDia(f.dia),
            v.tx || '—',
            v.tx ? money(v.recaudo) : '—',
            v.tiene_cierre ? money(v.cierre) : '—',
            a.tx || '—',
            a.tx ? money(a.recaudo) : '—',
            a.tiene_cierre ? money(a.cierre) : '—',
            money(f.total.recaudo),
            f.calza ? '✓' : '!',
          ],
          _warn: !f.calza,
        };
      }),
      [62, 28, 52, 52, 28, 52, 52, 58, 22],
      sec,
      { fs: 6.2, rowH: 10 }
    );

    const desc = activas.filter((f) => !f.calza);
    if (desc.length) {
      h2(doc, 'Días con diferencia recaudo / cierre', sec);
      for (const f of desc) {
        bullet(
          doc,
          `${fmtDia(f.dia)}: Vielka recaudo ${money(f.cobradores[COBS[0].id].recaudo)} vs cierre ${money(f.cobradores[COBS[0].id].cierre)}; ` +
            `Álvaro recaudo ${money(f.cobradores[COBS[1].id].recaudo)} vs cierre ${money(f.cobradores[COBS[1].id].cierre)}.`,
          sec
        );
      }
    }
  }

  feet(doc, `CrediCrece · Cierres contabilidad · ${desde} a ${hasta}`);
  doc.end();

  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(OUT));
    stream.on('error', reject);
  });
}

function kv(doc, label, value, seccion) {
  need(doc, 12, seccion);
  const y = doc.y;
  doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text(label, 48, y, { width: 120, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink).text(String(value), 170, y, { width: 380, lineBreak: false });
  doc.y = y + 12;
}

function bullet(doc, t, seccion) {
  need(doc, 14, seccion);
  doc.font('Helvetica').fontSize(8).fillColor(C.body).text(`· ${t}`, 52, doc.y, { width: 500, lineGap: 0.5 });
  doc.moveDown(0.1);
}

(async () => {
  const { desde, hasta } = parseArgs();
  if (desde <= CORTE_CARGA) {
    console.warn(`Nota: carga inicial ${CORTE_CARGA}; reporte desde ${desde}`);
  }

  const diasISO = listarDias(desde, hasta);
  const filas = [];
  for (const dia of diasISO) {
    filas.push(await cargarDia(dia));
  }

  const meses = agruparPorMes(filas);
  const todasActivas = filas.filter((f) => f.activo);
  const globalRes = resumenMes(todasActivas);

  const OUT = await generarPDF({ desde, hasta, meses, globalRes });

  console.log(
    JSON.stringify(
      {
        ok: true,
        pdf: OUT,
        periodo: { desde, hasta, corte_carga: CORTE_CARGA },
        dias_activos: globalRes.dias_activos,
        dias_calzan: globalRes.dias_calzan,
        total_recaudo: money(globalRes.total.recaudo),
        total_cierre: money(globalRes.total.cierre),
        por_cobrador: COBS.map((c) => ({
          cobrador: c.corto,
          ...globalRes.cobradores[c.id],
          recaudo_fmt: money(globalRes.cobradores[c.id].recaudo),
          cierre_fmt: money(globalRes.cobradores[c.id].cierre),
        })),
        meses: meses.map(([ym, f]) => ({ mes: ym, nombre: mesNombre(ym), ...resumenMes(f) })),
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
