/**
 * Reporte día a día: Vielka + Álvaro + Juan Carlos (admin).
 * PDF + Excel para contabilidad.
 *
 *   node src/scripts/reporte-cierres-dia-dia-completo.js
 *   node src/scripts/reporte-cierres-dia-dia-completo.js --desde 2026-08-01 --hasta 2026-08-31
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const PDFDocument = require('pdfkit');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO, toFechaISO } = require('../utils/zonaHoraria');

const CORTE_CARGA = '2026-07-31';
const DESDE_DEFAULT = '2026-08-01';
const TOL = 1.01;
const COBS = [
  { id: 'COB-mq879bqw', corto: 'Vielka', label: 'Vielka' },
  { id: 'COB-mq879qxc', corto: 'Álvaro', label: 'Álvaro' },
  { id: 'USER-ADMIN-1', corto: 'J.Carlos', label: 'Juan Carlos (admin)' },
];

const num = (n) => {
  const x = Number(String(n ?? 0).replace(/,/g, ''));
  return Number.isFinite(x) ? x : 0;
};
const money = (n) => {
  const x = num(n);
  const [ent, dec] = Math.abs(x).toFixed(2).split('.');
  return `${x < 0 ? '-' : ''}C$ ${ent.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`;
};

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

const fmtDia = (iso) => {
  const [y, m, d] = iso.split('-');
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const wd = new Date(`${iso}T12:00:00`).getDay();
  const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  return `${dias[wd]} ${Number(d)} ${meses[Number(m) - 1]} ${y}`;
};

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
    const ok =
      tx === 0 ? !cierre : Math.abs(recaudo - cierreM) <= TOL && cierreTx === tx;

    fila.cobradores[cob.id] = {
      corto: cob.corto,
      tx,
      recaudo,
      cierre: cierreM,
      calza: ok,
    };
    if (tx > 0) fila.activo = true;
    if (tx > 0 && !ok) fila.calza = false;
    fila.total.tx += tx;
    fila.total.recaudo += recaudo;
    fila.total.cierre += cierreM;
  }
  return fila;
}

function resumenGlobal(filas) {
  const activas = filas.filter((f) => f.activo);
  const res = {
    dias_activos: activas.length,
    dias_calzan: activas.filter((f) => f.calza).length,
    cobradores: {},
    total: { tx: 0, recaudo: 0, cierre: 0 },
  };
  for (const cob of COBS) {
    res.cobradores[cob.id] = { corto: cob.corto, tx: 0, recaudo: 0, cierre: 0, dias: 0 };
  }
  for (const f of activas) {
    res.total.tx += f.total.tx;
    res.total.recaudo += f.total.recaudo;
    res.total.cierre += f.total.cierre;
    for (const cob of COBS) {
      const c = f.cobradores[cob.id];
      if (c.tx > 0) {
        res.cobradores[cob.id].tx += c.tx;
        res.cobradores[cob.id].recaudo += c.recaudo;
        res.cobradores[cob.id].cierre += c.cierre;
        res.cobradores[cob.id].dias += 1;
      }
    }
  }
  return res;
}

function filasExcel(filas) {
  return filas
    .filter((f) => f.activo)
    .map((f) => {
      const v = f.cobradores[COBS[0].id];
      const a = f.cobradores[COBS[1].id];
      const j = f.cobradores[COBS[2].id];
      return {
        Fecha: f.dia,
        Dia: fmtDia(f.dia),
        Vielka_tx: v.tx,
        Vielka_recaudo: v.recaudo,
        Vielka_cierre: v.cierre,
        Alvaro_tx: a.tx,
        Alvaro_recaudo: a.recaudo,
        Alvaro_cierre: a.cierre,
        JuanCarlos_tx: j.tx,
        JuanCarlos_recaudo: j.recaudo,
        JuanCarlos_cierre: j.cierre,
        Total_tx: f.total.tx,
        Total_recaudo: f.total.recaudo,
        Total_cierre: f.total.cierre,
        Cuadra: f.calza ? 'SI' : 'NO',
      };
    });
}

function generarExcel({ desde, hasta, filas, globalRes }) {
  const outName = `Reporte_cierres_dia_dia_completo_${desde}_a_${hasta}.xlsx`;
  const OUT = path.join(__dirname, '../../../', outName);
  const wb = XLSX.utils.book_new();

  const detalle = filasExcel(filas);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detalle), 'Detalle_diario');

  const resumenCob = COBS.map((c) => {
    const g = globalRes.cobradores[c.id];
    return {
      Cobrador: g.corto,
      Dias_con_cobro: g.dias,
      Transacciones: g.tx,
      Recaudo: g.recaudo,
      Cierre: g.cierre,
    };
  });
  resumenCob.push({
    Cobrador: 'TOTAL',
    Dias_con_cobro: globalRes.dias_activos,
    Transacciones: globalRes.total.tx,
    Recaudo: globalRes.total.recaudo,
    Cierre: globalRes.total.cierre,
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumenCob), 'Resumen');

  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { campo: 'Desde', valor: desde },
      { campo: 'Hasta', valor: hasta },
      { campo: 'Corte carga', valor: CORTE_CARGA },
      { campo: 'Dias activos', valor: globalRes.dias_activos },
      { campo: 'Dias cuadrados', valor: globalRes.dias_calzan },
    ]),
    'Info'
  );

  XLSX.writeFile(wb, OUT);
  return OUT;
}

function generarPDF({ desde, hasta, filas, globalRes }) {
  const outName = `Reporte_cierres_dia_dia_completo_${desde}_a_${hasta}.pdf`;
  const OUT = path.join(__dirname, '../../../', outName);
  const doc = new PDFDocument({ size: 'LETTER', margin: 36, layout: 'landscape', bufferPages: true });
  const stream = fs.createWriteStream(OUT);
  doc.pipe(stream);

  const W = doc.page.width - 72;
  doc.font('Helvetica-Bold').fontSize(16).text('Cierres día a día — incluye Juan Carlos', 36, 36);
  doc.font('Helvetica').fontSize(9).text(`Periodo: ${desde} a ${hasta} · Generado ${new Date().toLocaleString('es-NI')}`, 36, 58);

  let y = 80;
  const rowH = 11;
  const cols = [68, 38, 58, 58, 38, 58, 58, 38, 58, 58, 48, 22];
  const headers = [
    'Fecha',
    'V.Tx',
    'V.Rec.',
    'V.Cie.',
    'Á.Tx',
    'Á.Rec.',
    'Á.Cie.',
    'J.Tx',
    'J.Rec.',
    'J.Cie.',
    'Total',
    'OK',
  ];

  const drawHead = () => {
    let x = 36;
    doc.rect(36, y, cols.reduce((a, b) => a + b, 0), 14).fill('#1c3d2e');
    doc.font('Helvetica-Bold').fontSize(7).fillColor('#fff');
    headers.forEach((h, i) => {
      doc.text(h, x + 2, y + 3, { width: cols[i] - 4, lineBreak: false });
      x += cols[i];
    });
    y += 14;
  };

  drawHead();
  doc.font('Helvetica').fontSize(6.5).fillColor('#1c1917');

  for (const f of filas.filter((x) => x.activo)) {
    if (y > doc.page.height - 50) {
      doc.addPage();
      y = 36;
      drawHead();
    }
    const v = f.cobradores[COBS[0].id];
    const a = f.cobradores[COBS[1].id];
    const j = f.cobradores[COBS[2].id];
    const cells = [
      fmtDia(f.dia),
      v.tx || '—',
      v.tx ? money(v.recaudo) : '—',
      v.tx ? money(v.cierre) : '—',
      a.tx || '—',
      a.tx ? money(a.recaudo) : '—',
      a.tx ? money(a.cierre) : '—',
      j.tx || '—',
      j.tx ? money(j.recaudo) : '—',
      j.tx ? money(j.cierre) : '—',
      money(f.total.recaudo),
      f.calza ? '✓' : '!',
    ];
    let x = 36;
    cells.forEach((cell, i) => {
      doc.text(String(cell), x + 2, y + 2, { width: cols[i] - 4, lineBreak: false });
      x += cols[i];
    });
    y += rowH;
  }

  y += 16;
  doc.font('Helvetica-Bold').fontSize(9).text('Resumen del periodo', 36, y);
  y += 14;
  for (const cob of COBS) {
    const g = globalRes.cobradores[cob.id];
    doc.font('Helvetica').fontSize(8).text(
      `${g.corto}: ${g.dias} días · ${g.tx} tx · recaudo ${money(g.recaudo)} · cierre ${money(g.cierre)}`,
      36,
      y,
      { width: W }
    );
    y += 12;
  }
  doc.font('Helvetica-Bold').fontSize(8).text(
    `TOTAL: ${globalRes.dias_activos} días activos · ${globalRes.total.tx} tx · ${money(globalRes.total.recaudo)}`,
    36,
    y
  );

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(OUT));
    stream.on('error', reject);
  });
}

(async () => {
  const { desde, hasta } = parseArgs();
  const diasISO = listarDias(desde, hasta);
  const filas = [];
  for (const dia of diasISO) {
    filas.push(await cargarDia(dia));
  }
  const globalRes = resumenGlobal(filas);
  const excel = generarExcel({ desde, hasta, filas, globalRes });
  const pdf = await generarPDF({ desde, hasta, filas, globalRes });

  console.log(
    JSON.stringify(
      {
        ok: true,
        excel,
        pdf,
        periodo: { desde, hasta },
        dias_activos: globalRes.dias_activos,
        total_recaudo: money(globalRes.total.recaudo),
        total_cierre: money(globalRes.total.cierre),
        por_cobrador: COBS.map((c) => ({
          ...globalRes.cobradores[c.id],
          recaudo_fmt: money(globalRes.cobradores[c.id].recaudo),
        })),
        detalle_activos: filasExcel(filas),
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
