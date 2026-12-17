/**
 * Valida archivos *new* en raíz vs nube TiDB.
 * - Saldos Credicrece al 26072026 new.xlsx
 * - Nuevos Creditos Julio 2026 new.xlsx
 *
 * Uso: node src/scripts/validar-archivos-new-vs-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '../../..');
const SALDOS_NEW = path.join(ROOT, 'Saldos Credicrece al 26072026 new.xlsx');
const NUEVOS_NEW = path.join(ROOT, 'Nuevos Creditos Julio 2026 new.xlsx');
const OUT = path.join(ROOT, 'Comparacion_new_vs_nube.xlsx');
const TOL = 2;

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function txt(v) {
  return String(v ?? '').trim();
}
function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}
function pick(row, ...keys) {
  for (const k of keys) if (row[k] != null && row[k] !== '') return row[k];
  for (const [k, v] of Object.entries(row)) {
    const nk = String(k).trim().toLowerCase();
    for (const want of keys) {
      if (nk === String(want).trim().toLowerCase()) return v;
    }
  }
  return '';
}
function codigoDeNo(no) {
  const n = parseInt(String(no).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}

(async () => {
  if (!fs.existsSync(SALDOS_NEW)) throw new Error('Falta ' + SALDOS_NEW);
  if (!fs.existsSync(NUEVOS_NEW)) throw new Error('Falta ' + NUEVOS_NEW);

  const saldosWb = XLSX.readFile(SALDOS_NEW);
  const saldos = XLSX.utils.sheet_to_json(saldosWb.Sheets[saldosWb.SheetNames[0]], {
    defval: '',
    raw: false,
  });
  const nuevosWb = XLSX.readFile(NUEVOS_NEW);
  const nuevos = XLSX.utils.sheet_to_json(nuevosWb.Sheets[nuevosWb.SheetNames[0]], {
    defval: '',
    raw: false,
  });

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [nube] = await conn.query(
    `SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.telefono, c.direccion,
            c.actividad_economica, u.email AS cobrador_email,
            p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_desembolsado,
            p.plazo_semanas, p.fecha_desembolso, p.monto_total_pagar,
            (SELECT ROUND(COALESCE(SUM(monto_pagado),0),2) FROM Pagos pg
             WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagado_hist
     FROM Clientes c
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL`
  );
  await conn.end();

  const byCode = new Map(nube.map((r) => [String(r.codigo).toUpperCase(), r]));

  // --- Saldos new vs nube ---
  const comparacion = [];
  const diferencias = [];
  const noEnNube = [];
  let ok = 0;

  for (const s of saldos) {
    const code = codigoDeNo(pick(s, 'No'));
    if (!code) continue;
    const saldoArch = num(pick(s, 'saldo_pendiente', ' saldo_pendiente '));
    const nombre = txt(pick(s, 'nombre_completo'));
    const cedula = txt(pick(s, 'cedula'));
    const n = byCode.get(code);
    const saldoNube = n && n.prestamo_id != null ? Number(n.saldo_pendiente) : null;
    const diff =
      saldoArch != null && saldoNube != null ? r2(saldoNube - saldoArch) : null;

    let estado = 'OK';
    if (!n || !n.prestamo_id) {
      estado =
        saldoArch != null && saldoArch <= TOL ? 'NO_EN_NUBE_SALDO_CERO' : 'NO_EN_NUBE';
    } else if (diff != null && Math.abs(diff) > TOL) {
      estado = 'DIFERENCIA_SALDO';
    }

    if (estado === 'OK') ok += 1;

    const row = {
      codigo_cliente: code,
      cedula,
      nombre_completo: nombre,
      saldo_archivo_new: saldoArch,
      saldo_nube: saldoNube,
      diferencia_nube_menos_archivo: diff,
      estado,
      cobrador_nube: n?.cobrador_email || '',
      pagado_hist_nube: n?.pagado_hist ?? '',
      total_contrato_nube: n?.monto_total_pagar != null ? Number(n.monto_total_pagar) : '',
    };
    comparacion.push(row);
    if (estado === 'DIFERENCIA_SALDO') diferencias.push(row);
    if (estado === 'NO_EN_NUBE' || estado === 'NO_EN_NUBE_SALDO_CERO') noEnNube.push(row);
  }

  const codesArch = new Set(comparacion.map((r) => r.codigo_cliente));
  const soloNube = [];
  for (const [code, n] of byCode) {
    if (!n.prestamo_id) continue;
    if (codesArch.has(code)) continue;
    soloNube.push({
      codigo_cliente: code,
      cedula: n.cedula,
      nombre_completo: n.nombre_completo,
      saldo_nube: Number(n.saldo_pendiente),
      cobrador_nube: n.cobrador_email,
      nota: 'En nube activo pero no aparece en Saldos *new*',
    });
  }

  // --- Nuevos créditos new vs nube ---
  const nuevosCmp = [];
  for (const r of nuevos) {
    const code = codigoDeNo(pick(r, 'No'));
    if (!code) continue;
    const n = byCode.get(code);
    const saldoArch = num(pick(r, 'saldo_pendiente', ' saldo_pendiente '));
    const montoArch = num(pick(r, 'monto_desembolsado', ' monto_desembolsado '));
    const plazoArch = num(pick(r, 'plazo_semanas'));
    const dirArch = txt(pick(r, 'direccion'));
    const telArch = txt(pick(r, 'telefono'));
    const actArch = txt(pick(r, 'actividad_economica'));
    const cobArch = txt(pick(r, 'cobrador_email'));
    const diasArch = txt(pick(r, 'dias_cobro'));
    const fdArch = txt(pick(r, 'fecha_desembolso'));

    let estado = 'OK';
    const issues = [];
    if (!n || !n.prestamo_id) {
      estado = 'NO_ESTA_EN_NUBE';
      issues.push('Crédito nuevo no existe como activo en TiDB');
    } else {
      if (saldoArch != null && Math.abs(Number(n.saldo_pendiente) - saldoArch) > TOL) {
        estado = 'DISCREPANCIA';
        issues.push(
          `Saldo archivo C$ ${saldoArch} vs nube C$ ${Number(n.saldo_pendiente)}`
        );
      }
      if (montoArch != null && Math.abs(Number(n.monto_desembolsado) - montoArch) > TOL) {
        estado = 'DISCREPANCIA';
        issues.push(
          `Desembolso archivo C$ ${montoArch} vs nube C$ ${Number(n.monto_desembolsado)}`
        );
      }
      if (plazoArch != null && Number(n.plazo_semanas) !== plazoArch) {
        estado = 'DISCREPANCIA';
        issues.push(`Plazo archivo ${plazoArch} vs nube ${n.plazo_semanas}`);
      }
      if (dirArch && !txt(n.direccion)) {
        issues.push('Archivo tiene dirección; nube vacía');
        if (estado === 'OK') estado = 'DATOS_FALTANTES_NUBE';
      }
    }

    nuevosCmp.push({
      codigo_cliente: code,
      nombre_archivo: txt(pick(r, 'nombre_completo')),
      cedula_archivo: txt(pick(r, 'cedula')),
      saldo_archivo: saldoArch,
      monto_archivo: montoArch,
      plazo_archivo: plazoArch,
      dias_cobro_archivo: diasArch,
      fecha_desembolso_archivo: fdArch,
      cobrador_archivo: cobArch,
      telefono_archivo: telArch,
      direccion_archivo: dirArch,
      actividad_archivo: actArch,
      en_nube: n && n.prestamo_id ? 'SI' : 'NO',
      saldo_nube: n?.prestamo_id != null ? Number(n.saldo_pendiente) : '',
      monto_nube: n?.prestamo_id != null ? Number(n.monto_desembolsado) : '',
      plazo_nube: n?.prestamo_id != null ? Number(n.plazo_semanas) : '',
      cobrador_nube: n?.cobrador_email || '',
      direccion_nube: n?.direccion || '',
      estado,
      detalle: issues.join(' | '),
    });
  }

  const resumen = [
    { fuente: path.basename(SALDOS_NEW), metric: 'filas', valor: saldos.length },
    { fuente: 'nube', metric: 'activos', valor: [...byCode.values()].filter((x) => x.prestamo_id).length },
    { fuente: 'saldos_new', metric: 'OK_tol_2', valor: ok },
    { fuente: 'saldos_new', metric: 'diferencia_saldo', valor: diferencias.length },
    { fuente: 'saldos_new', metric: 'no_en_nube', valor: noEnNube.filter((x) => x.estado === 'NO_EN_NUBE').length },
    {
      fuente: 'saldos_new',
      metric: 'no_en_nube_saldo_cero',
      valor: noEnNube.filter((x) => x.estado === 'NO_EN_NUBE_SALDO_CERO').length,
    },
    { fuente: 'saldos_new', metric: 'solo_en_nube', valor: soloNube.length },
    { fuente: path.basename(NUEVOS_NEW), metric: 'filas', valor: nuevos.length },
    {
      fuente: 'nuevos_new',
      metric: 'no_en_nube',
      valor: nuevosCmp.filter((x) => x.estado === 'NO_ESTA_EN_NUBE').length,
    },
    {
      fuente: 'nuevos_new',
      metric: 'discrepancias',
      valor: nuevosCmp.filter((x) => x.estado !== 'OK' && x.estado !== 'NO_ESTA_EN_NUBE').length,
    },
    { fuente: 'tol_C$', metric: 'tolerancia', valor: TOL },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(comparacion), 'Saldos_vs_nube');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(diferencias), 'Diff_saldos');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(noEnNube), 'No_en_nube');
  if (soloNube.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(soloNube), 'Solo_en_nube');
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(nuevosCmp), 'Nuevos_vs_nube');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch {
    /* ignore */
  }

  const topDiff = diferencias
    .slice()
    .sort(
      (a, b) =>
        Math.abs(Number(b.diferencia_nube_menos_archivo) || 0) -
        Math.abs(Number(a.diferencia_nube_menos_archivo) || 0)
    )
    .slice(0, 20);

  console.log(
    JSON.stringify(
      {
        resumen,
        top_diff_saldos: topDiff,
        no_en_nube: noEnNube,
        nuevos_vs_nube: nuevosCmp,
        solo_nube_count: soloNube.length,
        out: OUT,
      },
      null,
      2
    )
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
