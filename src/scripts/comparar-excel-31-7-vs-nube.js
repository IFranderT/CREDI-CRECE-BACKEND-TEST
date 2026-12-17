/**
 * Compara 31-7-26.xlsx vs nube.
 * node src/scripts/comparar-excel-31-7-vs-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const EXCEL = path.join(__dirname, '../../../31-7-26.xlsx');

async function main() {
  const rows = XLSX.utils.sheet_to_json(
    XLSX.readFile(EXCEL, { raw: true }).Sheets['carga'] ||
      XLSX.readFile(EXCEL, { raw: true }).Sheets[
        XLSX.readFile(EXCEL).SheetNames[0]
      ],
    { defval: null, raw: true }
  );

  const byCed = new Map();
  for (const r of rows) {
    byCed.set(String(r.cedula || '').trim().toUpperCase(), r);
  }

  const nube = await query(`
    SELECT c.cedula, c.nombre_completo,
      p.monto_desembolsado, p.plazo_semanas, p.monto_total_pagar, p.saldo_pendiente,
      COALESCE((SELECT SUM(monto_pagado) FROM Pagos g WHERE g.prestamo_id=p.id AND g.deleted_at IS NULL),0) AS sum_pagos,
      COALESCE((SELECT SUM(semanas_extra) FROM Historial_Prorrogas h WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL),0) AS sem_pr
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL
  `);

  let match = 0;
  let missExcel = 0;
  let missNube = 0;
  let badSaldo = 0;
  let badPr = 0;
  let badPagado = 0;
  let badTotal = 0;
  const samples = { pr: [], saldo: [], pagado: [], total: [], missing: [] };
  const nubeCed = new Set();

  for (const n of nube) {
    const ced = String(n.cedula || '').trim().toUpperCase();
    nubeCed.add(ced);
    const e = byCed.get(ced);
    if (!e) {
      missExcel += 1;
      if (samples.missing.length < 3) {
        samples.missing.push({ side: 'nube_sin_excel', ced, nom: n.nombre_completo });
      }
      continue;
    }

    const mon = Number(e.monto_desembolsado);
    const plazo = Number(e.plazo_semanas);
    const pr = Number(e.semanas_prorroga || 0);
    let tasa = Number(e.tasa_mensual);
    if (!Number.isFinite(tasa)) tasa = 0.1;
    if (tasa > 1) tasa /= 100;
    const totalProd = Number((mon * (1 + (tasa * plazo) / 4)).toFixed(2));
    const salE = Number(e.saldo_pendiente);
    const totalEsperado = salE > totalProd + 0.02 ? salE : totalProd;
    const pagE = salE > totalProd + 0.02 ? 0 : Number((totalProd - salE).toFixed(2));
    const plazoTotal = plazo + pr;

    const nSal = Number(n.saldo_pendiente);
    const nTot = Number(n.monto_total_pagar);
    const nPag = Number(n.sum_pagos);
    const nPr = Number(n.sem_pr);
    const nPlazo = Number(n.plazo_semanas);

    let ok = true;
    if (Math.abs(nSal - salE) > 1.5) {
      badSaldo += 1;
      ok = false;
      if (samples.saldo.length < 5) {
        samples.saldo.push({ nom: n.nombre_completo, excel: salE, nube: nSal });
      }
    }
    if (Math.abs(nPr - pr) > 0.01) {
      badPr += 1;
      ok = false;
      if (samples.pr.length < 5) {
        samples.pr.push({
          nom: n.nombre_completo,
          excel: pr,
          nube: nPr,
          plazoNube: nPlazo,
          plazoEsp: plazoTotal,
        });
      }
    }
    if (Math.abs(nPag - pagE) > 1.5) {
      badPagado += 1;
      ok = false;
      if (samples.pagado.length < 5) {
        samples.pagado.push({
          nom: String(n.nombre_completo).slice(0, 35),
          excel: pagE,
          nube: nPag,
        });
      }
    }
    if (Math.abs(nTot - totalEsperado) > 1.5) {
      badTotal += 1;
      ok = false;
      if (samples.total.length < 5) {
        samples.total.push({
          nom: String(n.nombre_completo).slice(0, 35),
          excel: totalEsperado,
          nube: nTot,
        });
      }
    }
    // plazo total en nube = base + pr
    if (Math.abs(nPlazo - plazoTotal) > 0.01) {
      ok = false;
    }
    if (ok) match += 1;
  }

  for (const [ced, e] of byCed) {
    if (!nubeCed.has(ced)) {
      missNube += 1;
      if (samples.missing.length < 5) {
        samples.missing.push({ side: 'excel_sin_nube', ced, nom: e.nombre_completo });
      }
    }
  }

  const out = {
    excel_filas: rows.length,
    nube_prestamos: nube.length,
    match_completo: match,
    miss_excel: missExcel,
    miss_nube: missNube,
    bad_saldo: badSaldo,
    bad_prorroga: badPr,
    bad_pagado: badPagado,
    bad_total: badTotal,
    samples,
    veredicto:
      match === rows.length &&
      missExcel === 0 &&
      missNube === 0 &&
      badSaldo === 0 &&
      badPr === 0 &&
      badPagado === 0 &&
      badTotal === 0
        ? 'OK: nube coincide con 31-7-26.xlsx'
        : 'HAY DIFERENCIAS — ver contadores y samples',
  };
  console.log(JSON.stringify(out, null, 2));
  await pool.end();
  if (!String(out.veredicto).startsWith('OK')) process.exitCode = 2;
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
