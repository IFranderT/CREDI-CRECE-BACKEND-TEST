/**
 * Ajusta saldo_pendiente en la nube al valor saldo_que_debia_ser_al_26 del análisis v3.
 *
 * Uso: node src/scripts/aplicar-saldo-debia-a-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const { v4: uuidv4 } = require('uuid');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const ROOT = path.join(__dirname, '../../..');
const V3 = path.join(ROOT, 'new_Inconsistencias_justificadas_cobros_formulario_v3.xlsx');
const OUT = path.join(ROOT, 'Aplicacion_saldo_debia_a_nube.xlsx');
const TOL = 2;

function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}

function fechaPagoISO(v) {
  if (v == null || v === '') return '2026-07-26';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Managua',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(v);
    } catch {
      return v.toISOString().slice(0, 10);
    }
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return '2026-07-26';
}

(async () => {
  const todas = XLSX.utils.sheet_to_json(
    XLSX.readFile(V3).Sheets.Todos_con_columnas,
    { defval: '' }
  );

  const targets = [];
  for (const r of todas) {
    const code = String(r.codigo_cliente || '').toUpperCase();
    const debia = r.saldo_que_debia_ser_al_26;
    const nube = r.saldo_que_tienen_nube;
    if (!code || debia === '' || debia == null || nube === '' || nube == null) continue;
    const d = Number(debia);
    const n = Number(nube);
    if (!Number.isFinite(d) || !Number.isFinite(n)) continue;
    if (Math.abs(n - d) <= TOL) continue;
    targets.push({
      codigo: code,
      nombre: r.nombre_completo,
      saldo_debia: r2(d),
      saldo_nube_antes: r2(n),
      archivo: r.saldo_archivo_new === '' ? null : Number(r.saldo_archivo_new),
    });
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const resultados = [];

  for (const t of targets) {
    const [rows] = await conn.query(
      `SELECT p.id, p.saldo_pendiente, p.monto_total_pagar, p.estado, c.cobrador_id, p.fecha_desembolso
       FROM Prestamos p
       JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
       LIMIT 1`,
      [t.codigo]
    );
    if (!rows.length) {
      resultados.push({ ...t, estado: 'NO_EN_NUBE' });
      continue;
    }
    const p = rows[0];
    const total = Number(p.monto_total_pagar) || 0;
    const nuevoSaldo = Math.max(0, t.saldo_debia);
    const pagadoHist = r2(Math.max(0, total - nuevoSaldo));
    const nuevoEstado = nuevoSaldo <= TOL ? 'Pagado' : 'Activo';

    try {
      await conn.beginTransaction();

      await conn.execute(
        `UPDATE Prestamos SET
           saldo_pendiente = ?,
           estado = ?,
           updated_at = NOW(),
           is_synced = 1
         WHERE id = ?`,
        [nuevoSaldo, nuevoEstado, p.id]
      );

      // Reemplazar abono histórico consolidado de carga/admin
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1, updated_at = NOW()
         WHERE prestamo_id = ? AND deleted_at IS NULL AND registrado_por_admin = 1`,
        [p.id]
      );

      if (pagadoHist > TOL) {
        const fecha = fechaPagoISO(p.fecha_desembolso);
        await conn.execute(
          `INSERT INTO Pagos
             (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
              is_synced, registrado_por_admin, operador_id)
           VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
          [uuidv4(), p.id, p.cobrador_id || null, pagadoHist, fecha, p.cobrador_id || null]
        );
      }

      await conn.commit();
      resultados.push({
        ...t,
        prestamo_id: p.id,
        total_contrato: total,
        saldo_despues: nuevoSaldo,
        estado_prestamo: nuevoEstado,
        pagado_hist: pagadoHist,
        estado: 'CORREGIDO',
      });
    } catch (e) {
      try {
        await conn.rollback();
      } catch (_) {
        /* ignore */
      }
      resultados.push({ ...t, estado: 'ERROR', error: e.message });
      console.error(t.codigo, e.message);
    }
  }

  let version = null;
  try {
    version = await bumpCarteraVersion(conn);
  } catch (e) {
    console.warn('bumpCarteraVersion:', e.message);
  }

  await conn.end();

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultados), 'Aplicados');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        nota: 'saldo_pendiente nube ← saldo_que_debia_ser_al_26 del análisis v3',
      },
      { nota: `cartera_version: ${version}` },
    ]),
    'Notas'
  );
  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (_) {
    /* ignore */
  }

  const ok = resultados.filter((r) => r.estado === 'CORREGIDO').length;
  const err = resultados.filter((r) => r.estado === 'ERROR').length;
  console.log(
    JSON.stringify(
      {
        targets: targets.length,
        corregidos: ok,
        errores: err,
        version,
        sample: resultados.filter((r) => r.estado === 'CORREGIDO').slice(0, 5),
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
