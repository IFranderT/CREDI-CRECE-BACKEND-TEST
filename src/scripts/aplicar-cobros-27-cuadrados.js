/**
 * DEPRECATED (modelo flexible saldo + pagos):
 * Aplicaba cobros repartiendo en Cuotas_Calendario. Conservar como histórico.
 *
 * Revisa cobros 2026-07-27 vs nube y aplica solo los que cuadran
 * (nube - pago ≈ saldo del formulario).
 *
 * Uso: node src/scripts/aplicar-cobros-27-cuadrados.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { aplicarMontoACuotas } = require('../utils/registrarPagoNube');
const { sincronizarCuotasTrasCierrePagado } = require('../utils/cuotasCalendario');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const ROOT = path.join(__dirname, '../../..');
const COBROS = path.join(ROOT, 'Cobros formulario.xlsx');
const OUT = path.join(ROOT, 'Aplicacion_cobros_27_julio.xlsx');
const FECHA = '2026-07-27';
const TOL = 2;

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}
function fechaISO(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Managua' }).format(v);
  }
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : '';
  }
  const s = String(v || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
}
function codigoDe(id) {
  const n = parseInt(String(id).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}

(async () => {
  const cob = XLSX.utils.sheet_to_json(
    XLSX.readFile(COBROS, { cellDates: true }).Sheets['Respuestas de formulario 1'],
    { defval: '', raw: true }
  );
  const del27 = cob
    .map((r) => ({
      fecha: fechaISO(r.Timestamp),
      codigo: codigoDe(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: num(r['Pago: '] ?? r['Pago:']) || 0,
      saldo_form: num(r['Saldo: '] ?? r['Saldo:']),
      usuario: r.Usuario,
    }))
    .filter((x) => x.fecha === FECHA && x.pago > 0 && x.codigo);

  const byCode = new Map();
  for (const c of del27) {
    if (!byCode.has(c.codigo)) byCode.set(c.codigo, []);
    byCode.get(c.codigo).push(c);
  }

  const nube = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, p.id AS prestamo_id, p.saldo_pendiente, p.estado
    FROM Clientes c
    JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL AND p.estado='Activo'
    WHERE c.deleted_at IS NULL
  `);
  const byNube = new Map(nube.map((r) => [String(r.codigo).toUpperCase(), r]));

  const ok = [];
  const no = [];
  const sinActivo = [];
  for (const [code, list] of byCode) {
    const pago = r2(list.reduce((s, x) => s + x.pago, 0));
    const last = list[list.length - 1];
    const saldoForm = last.saldo_form;
    const n = byNube.get(code);
    if (!n) {
      sinActivo.push({ code, nombre: list[0].nombre, pago, saldoForm });
      continue;
    }
    const saldoNube = Number(n.saldo_pendiente);
    const saldoTras = r2(Math.max(0, saldoNube - pago));
    const match = saldoForm != null && Math.abs(saldoTras - saldoForm) <= TOL;
    const row = {
      code,
      nombre: n.nombre_completo,
      prestamo_id: n.prestamo_id,
      cobrador_id: n.cobrador_id,
      pago,
      saldo_nube: saldoNube,
      saldo_form_despues: saldoForm,
      saldo_si_aplico: saldoTras,
      match,
      usuario: last.usuario,
    };
    if (match) ok.push(row);
    else no.push(row);
  }

  const conn = await getConnection();
  const aplicados = [];
  const omitidos = [];
  const errores = [];
  try {
    for (const row of ok) {
      const [dup] = await conn.execute(
        `SELECT id FROM Pagos
         WHERE prestamo_id = ? AND deleted_at IS NULL AND DATE(fecha_pago) = ?
         LIMIT 1`,
        [row.prestamo_id, FECHA]
      );
      if (dup.length) {
        omitidos.push({ ...row, motivo: 'ya_tiene_pago_27' });
        continue;
      }
      try {
        await conn.beginTransaction();
        await conn.execute(
          `INSERT INTO Pagos
             (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
              is_synced, registrado_por_admin, operador_id)
           VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
          [uuidv4(), row.prestamo_id, row.cobrador_id || null, row.pago, FECHA, row.cobrador_id || null]
        );
        await aplicarMontoACuotas(conn, row.prestamo_id, row.pago, FECHA);
        const liquidado = row.saldo_si_aplico <= TOL;
        await conn.execute(
          `UPDATE Prestamos SET saldo_pendiente = ?, estado = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
          [liquidado ? 0 : row.saldo_si_aplico, liquidado ? 'Pagado' : 'Activo', row.prestamo_id]
        );
        if (liquidado) {
          try {
            await sincronizarCuotasTrasCierrePagado(conn, row.prestamo_id);
          } catch (_) {
            await conn.execute(
              `UPDATE Cuotas_Calendario SET monto_pagado = monto_programado, estado = 'Pagada', is_synced = 1, updated_at = NOW()
               WHERE prestamo_id = ? AND deleted_at IS NULL AND estado IN ('Programada','Parcial')`,
              [row.prestamo_id]
            );
          }
        }
        await conn.commit();
        aplicados.push({
          codigo: row.code,
          nombre: row.nombre,
          pago: row.pago,
          saldo_antes: row.saldo_nube,
          saldo_despues: liquidado ? 0 : row.saldo_si_aplico,
          estado: liquidado ? 'Pagado' : 'Activo',
          usuario_form: row.usuario,
        });
      } catch (e) {
        await conn.rollback();
        errores.push({ codigo: row.code, nombre: row.nombre, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion();
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(aplicados), 'Aplicados');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(no.map((r) => ({ ...r, motivo: 'no_cuadra' }))),
    'No_cuadran'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(omitidos), 'Omitidos');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(errores.length ? errores : [{ ok: 1 }]),
    'Errores'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sinActivo), 'Sin_activo');
  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (_) {
    /* ignore */
  }

  console.log(
    JSON.stringify(
      {
        candidatos_ok: ok.length,
        aplicados: aplicados.length,
        no_cuadran: no.length,
        omitidos: omitidos.length,
        errores: errores.length,
        sin_activo: sinActivo.length,
        gloria: aplicados.find((a) => a.codigo === 'CC-185'),
        version,
        out: OUT,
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
  } catch (_) {
    /* ignore */
  }
  process.exit(1);
});
