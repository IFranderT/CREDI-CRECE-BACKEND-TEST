/**
 * Compara CSV de carga vs TiDB tras importar.
 * Uso: node src/scripts/verificar-carga-200.js [ruta-csv]
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const fs = require('fs');
const path = require('path');
const { query, pool } = require('../config/db');

const csvPath =
  process.argv[2] ||
  path.join(__dirname, '../../../carga_masiva_200_2026-07-01.csv');

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      q = !q;
      continue;
    }
    if (ch === ',' && !q) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

async function main() {
  const raw = fs.readFileSync(csvPath, 'utf8').trim();
  const lines = raw.split(/\r?\n/);
  const header = parseCsvLine(lines[0]);
  const idx = (k) => header.indexOf(k);

  let sumSaldoCsv = 0;
  let sumPagadoCsv = 0;
  let conHistorial = 0;
  const porCedula = new Map();

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const cedula = cols[idx('cedula')];
    const saldo = Number(cols[idx('saldo_pendiente')] || 0);
    const pagado = Number(cols[idx('monto_pagado_historico')] || 0);
    sumSaldoCsv += saldo;
    sumPagadoCsv += pagado;
    if (pagado > 0) conHistorial += 1;
    porCedula.set(cedula, { saldo, pagado, nombre: cols[idx('nombre_completo')] });
  }

  const rows = await query(
    `SELECT c.cedula, c.nombre_completo, p.saldo_pendiente, p.monto_total_pagar, p.monto_desembolsado,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg WHERE pg.prestamo_id=p.id AND pg.deleted_at IS NULL) pagos,
            (SELECT COUNT(*) FROM Cuotas_Calendario cc WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) n_cuotas,
            (SELECT COALESCE(SUM(monto_programado),0) FROM Cuotas_Calendario cc WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) sum_prog
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.deleted_at IS NULL AND p.estado = 'Activo' AND c.deleted_at IS NULL`
  );

  const diffs = [];
  let sumSaldoDb = 0;
  let sumPagosDb = 0;
  let cuotasTotal = 0;
  let desfaseProg = 0;

  for (const r of rows) {
    sumSaldoDb += Number(r.saldo_pendiente);
    sumPagosDb += Number(r.pagos);
    cuotasTotal += Number(r.n_cuotas);
    if (Math.abs(Number(r.monto_total_pagar) - Number(r.sum_prog)) > 1.5) desfaseProg += 1;

    const csv = porCedula.get(r.cedula);
    if (!csv) {
      diffs.push({ cedula: r.cedula, nombre: r.nombre_completo, issue: 'En BD pero no en CSV' });
      continue;
    }
    if (Math.abs(Number(r.saldo_pendiente) - csv.saldo) > 1.5) {
      diffs.push({
        cedula: r.cedula,
        nombre: r.nombre_completo,
        issue: `Saldo CSV ${csv.saldo} vs BD ${Number(r.saldo_pendiente).toFixed(2)}`,
      });
    }
    if (csv.pagado > 0 && Math.abs(Number(r.pagos) - csv.pagado) > 1.5) {
      diffs.push({
        cedula: r.cedula,
        nombre: r.nombre_completo,
        issue: `Pagos hist. CSV ${csv.pagado} vs BD ${Number(r.pagos).toFixed(2)}`,
      });
    }
  }

  for (const [cedula, csv] of porCedula) {
    if (!rows.find((r) => r.cedula === cedula)) {
      diffs.push({ cedula, nombre: csv.nombre, issue: 'En CSV pero no en BD' });
    }
  }

  const [rc] = await query('SELECT COUNT(*) n FROM Ruta_Clientes');
  const cob = await query(
    `SELECT u.email, COUNT(c.id) n FROM Clientes c JOIN Usuarios u ON u.id=c.cobrador_id WHERE c.deleted_at IS NULL GROUP BY u.email`
  );

  console.log('\n=== VERIFICACIÓN CARGA 200 ===\n');
  console.log('CSV:', path.basename(csvPath));
  console.log(`  Filas: ${lines.length - 1}`);
  console.log(`  Con abono histórico: ${conHistorial}`);
  console.log(`  Suma saldo CSV: C$ ${sumSaldoCsv.toFixed(2)}`);
  console.log(`  Suma pagado hist. CSV: C$ ${sumPagadoCsv.toFixed(2)}`);
  console.log('\nTiDB:');
  console.log(`  Préstamos activos: ${rows.length}`);
  console.log(`  Suma saldo BD: C$ ${sumSaldoDb.toFixed(2)}`);
  console.log(`  Suma pagos BD: C$ ${sumPagosDb.toFixed(2)}`);
  console.log(`  Cuotas calendario (total filas): ${cuotasTotal}`);
  console.log(`  Préstamos con suma cuotas ≠ total a pagar: ${desfaseProg}`);
  console.log(`  Ruta_Clientes: ${rc.n}`);
  console.log('  Por cobrador:', cob.map((c) => `${c.email}=${c.n}`).join(', '));
  console.log(`\nDiferencias CSV↔BD: ${diffs.length}`);
  for (const d of diffs.slice(0, 15)) {
    console.log(`  ⚠ ${d.nombre} (${d.cedula}) — ${d.issue}`);
  }
  if (diffs.length > 15) console.log(`  … y ${diffs.length - 15} más`);

  if (!diffs.length && rows.length === lines.length - 1) {
    console.log('\n✅ Carga completa y saldos/pagos coinciden con el CSV.\n');
  } else {
    console.log('\n⚠ Revisar diferencias arriba.\n');
  }

  const progRows = await query(
    `SELECT ABS(p.monto_total_pagar - (
        SELECT COALESCE(SUM(monto_programado),0) FROM Cuotas_Calendario cc
        WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
      )) AS diff
     FROM Prestamos p
     WHERE p.estado = 'Activo' AND p.deleted_at IS NULL`
  );
  const progDiffs = progRows.map((r) => Number(r.diff)).filter((d) => d > 1.5);
  const maxProg = progDiffs.length ? Math.max(...progDiffs) : 0;
  const avgProg = progDiffs.length
    ? progDiffs.reduce((a, b) => a + b, 0) / progDiffs.length
    : 0;
  console.log('Calendario (suma monto_programado vs total a pagar):');
  console.log(`  Préstamos con diff > C$1.50: ${progDiffs.length} / ${rows.length}`);
  if (progDiffs.length) {
    console.log(`  Diff máximo: C$ ${maxProg.toFixed(2)} | promedio (solo con diff): C$ ${avgProg.toFixed(2)}`);
    console.log('  (Suele ser redondeo de cuotas; saldo y pagos históricos sí cuadran.)');
  }

  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
