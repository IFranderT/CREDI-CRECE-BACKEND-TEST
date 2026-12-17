/**
 * Compara "Ingresos Agosto 2026.xlsx" vs recaudo nube día a día (Vielka + Álvaro + Juan Carlos).
 * Solo lectura — no modifica nada.
 *
 *   node src/scripts/comparar-ingresos-agosto-2026-vs-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../Ingresos Agosto 2026.xlsx');
const OUT = path.join(__dirname, '../../../Comparacion_Ingresos_Agosto_2026_vs_nube.xlsx');
const TOL = 1.01;
const COBS = [
  { id: 'COB-mq879bqw', corto: 'Vielka' },
  { id: 'COB-mq879qxc', corto: 'Álvaro' },
  { id: 'USER-ADMIN-1', corto: 'J.Carlos' },
];

const money = (n) => Number(Number(n || 0).toFixed(2));

function parseIngresosArchivo() {
  const rows = XLSX.utils.sheet_to_json(XLSX.readFile(FILE, { raw: true, cellDates: true }).Sheets['Hoja1'], {
    header: 1,
    defval: null,
  });
  const map = new Map();
  let totalArch = null;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length < 2) continue;
    const rawFecha = r[0];
    const ingreso = money(r[1]);
    if (rawFecha == null || String(rawFecha).toLowerCase() === 'totales') {
      if (String(rawFecha || r[0] || '').toLowerCase().includes('total') || i >= rows.length - 3) {
        if (ingreso > 0 && !totalArch) totalArch = ingreso;
      }
      continue;
    }
    let iso;
    if (rawFecha instanceof Date && !Number.isNaN(rawFecha.getTime())) {
      iso = rawFecha.toISOString().slice(0, 10);
    } else {
      const s = String(rawFecha).trim();
      if (!/^\d{4}-\d{2}-\d{2}/.test(s)) continue;
      iso = s.slice(0, 10);
    }
    map.set(iso, ingreso);
  }
  if (!totalArch) {
    totalArch = money([...map.values()].reduce((s, x) => s + x, 0));
  }
  return { porDia: map, totalArch };
}

async function recaudoDia(dia) {
  const { inicio, fin } = rangoDiaLocal(dia);
  const det = {};
  let total = 0;
  for (const cob of COBS) {
    const [r] = await query(
      `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) m
       FROM Pagos WHERE deleted_at IS NULL AND cobrador_id=?
         AND fecha_pago >= ? AND fecha_pago < ?`,
      [cob.id, inicio, fin]
    );
    det[cob.corto] = { tx: Number(r.n), recaudo: money(r.m) };
    total += money(r.m);
  }
  return { total: money(total), det };
}

(async () => {
  const { porDia, totalArch } = parseIngresosArchivo();
  const dias = [...porDia.keys()].sort();
  const comparacion = [];
  let sumNube = 0;
  let sumArch = 0;
  let ok = 0;
  let desc = 0;

  for (const dia of dias) {
    const arch = money(porDia.get(dia));
    const nube = await recaudoDia(dia);
    sumArch += arch;
    sumNube += nube.total;
    const diff = money(nube.total - arch);
    const cuadra = Math.abs(diff) <= TOL;
    if (cuadra) ok++;
    else desc++;
    comparacion.push({
      fecha: dia,
      ingresos_archivo: arch,
      recaudo_nube_total: nube.total,
      vielka: nube.det.Vielka.recaudo,
      alvaro: nube.det.Álvaro.recaudo,
      juan_carlos: nube.det['J.Carlos'].recaudo,
      diferencia: diff,
      cuadra: cuadra ? 'SI' : 'NO',
    });
  }

  const descuadres = comparacion.filter((c) => c.cuadra === 'NO');
  const resumen = {
    dias_comparados: comparacion.length,
    dias_cuadrados: ok,
    dias_descuadre: desc,
    suma_ingresos_archivo: money(sumArch),
    suma_recaudo_nube: money(sumNube),
    diferencia_global: money(sumNube - sumArch),
    total_fila_archivo: totalArch,
  };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(comparacion), 'Comparacion_diaria');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(descuadres.length ? descuadres : [{ info: 'Sin descuadres' }]),
    'Descuadres'
  );
  XLSX.writeFile(wb, OUT);

  console.log(JSON.stringify({ resumen, descuadres, excel: OUT }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
