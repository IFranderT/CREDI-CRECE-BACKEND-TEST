/**
 * Alinea Saldos Credicrece al 26072026 new.xlsx al saldo_que_debia_ser_al_26
 * (ya aplicado en nube). NO modifica el saldo_inicial de Nuevos Créditos
 * (ese archivo debe conservar el saldo al desembolso).
 *
 * No reactiva liquidaciones del 27 (CC-109, CC-186).
 *
 * Uso: node src/scripts/alinear-archivos-saldo-debia.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '../../..');
const V3B = path.join(ROOT, 'new_Inconsistencias_justificadas_cobros_formulario_v3b.xlsx');
const V3 = path.join(ROOT, 'new_Inconsistencias_justificadas_cobros_formulario_v3.xlsx');
const SALDOS = path.join(ROOT, 'Saldos Credicrece al 26072026 new.xlsx');
const NUEVOS = path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx');
const OUT_REP = path.join(ROOT, 'Alineacion_archivos_saldo_debia.xlsx');
const TOL = 2;
const NO_REACTIVAR = new Set(['CC-109', 'CC-186', 'CC-123', 'CC-143', 'CC-172', 'CC-199']);

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}
function codigoDe(id) {
  const n = parseInt(String(id).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}
function pickKey(row, ...wants) {
  for (const k of Object.keys(row)) {
    const nk = String(k).trim().toLowerCase();
    if (wants.some((w) => nk === String(w).trim().toLowerCase())) return k;
  }
  return null;
}

(async () => {
  const analisisPath = fs.existsSync(V3B) ? V3B : V3;
  const todas = XLSX.utils.sheet_to_json(
    XLSX.readFile(analisisPath).Sheets.Todos_con_columnas,
    { defval: '' }
  );
  const debiaByCode = new Map();
  for (const r of todas) {
    const code = String(r.codigo_cliente || '').toUpperCase();
    if (!code || NO_REACTIVAR.has(code)) continue;
    if (r.saldo_que_debia_ser_al_26 === '' || r.saldo_que_debia_ser_al_26 == null) continue;
    debiaByCode.set(code, {
      debia: r2(Number(r.saldo_que_debia_ser_al_26)),
      nube: r.saldo_que_tienen_nube === '' ? null : Number(r.saldo_que_tienen_nube),
      origen: r.origen_saldo_inicial,
      nombre: r.nombre_completo,
    });
  }

  // --- Saldos new ---
  const swb = XLSX.readFile(SALDOS);
  const sName = swb.SheetNames[0];
  const saldos = XLSX.utils.sheet_to_json(swb.Sheets[sName], { defval: '', raw: false });
  const cambiosSaldos = [];
  for (const row of saldos) {
    const code = codigoDe(row.No);
    const info = debiaByCode.get(code);
    if (!info) continue;
    const saldoKey = pickKey(row, 'saldo_pendiente') || ' saldo_pendiente ';
    const arch = num(row[saldoKey]);
    if (arch != null && Math.abs(arch - info.debia) <= TOL) continue;
    // Solo alinear si nube ya está en debía (o no hay nube pero tenemos debía)
    if (info.nube != null && Math.abs(info.nube - info.debia) > TOL) continue;
    cambiosSaldos.push({
      codigo: code,
      nombre: info.nombre,
      saldo_antes: arch,
      saldo_despues: info.debia,
      origen: info.origen,
    });
    row[saldoKey] = info.debia;
  }
  const wsS = XLSX.utils.json_to_sheet(saldos);
  const wbS = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbS, wsS, sName);
  XLSX.writeFile(wbS, SALDOS);
  try {
    XLSX.writeFile(wbS, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(SALDOS)));
  } catch (_) {
    /* ignore */
  }

  // --- Nuevos Julio: NO tocar saldo (debe quedar el inicial al desembolso) ---
  const cambiosNuevos = [];
  console.log('Nuevos Julio: saldo_pendiente no se modifica (es saldo al desembolso).');


  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cambiosSaldos), 'Saldos_new');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cambiosNuevos), 'Nuevos_julio');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        no_reactivados: 'CC-109, CC-186',
        motivo: 'Liquidación real el 2026-07-27; corte análisis es al 26. Correcto que no estén activos en nube.',
      },
      {
        nota: 'Archivos alineados a saldo_que_debia (= nube). La carga de ayer no se regenera.',
      },
    ]),
    'Notas'
  );
  XLSX.writeFile(wb, OUT_REP);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT_REP)));
  } catch (_) {
    /* ignore */
  }

  console.log(
    JSON.stringify(
      {
        cambios_saldos_new: cambiosSaldos.length,
        cambios_nuevos_julio: cambiosNuevos.length,
        sample_saldos: cambiosSaldos.slice(0, 8),
        sample_nuevos: cambiosNuevos.slice(0, 8),
        out: OUT_REP,
      },
      null,
      2
    )
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
