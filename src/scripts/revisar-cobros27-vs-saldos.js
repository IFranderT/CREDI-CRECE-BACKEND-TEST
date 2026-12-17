/**
 * Revisa cobros 2026-07-27 vs saldos actuales en nube.
 * Regla: saldo_form = saldo DESPUÉS del pago.
 * Nuevos (CC-109, CC-186): ignorar liquidación vieja.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { pool, query } = require('../config/db');

const ROOT = path.join(__dirname, '../../..');
const COBROS = path.join(ROOT, 'Cobros formulario.xlsx');
const FECHA = '2026-07-27';
const TOL = 2;
const NUEVOS_IGNORAR = new Set(['CC-109', 'CC-186']);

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

  const nube = await query(
    `SELECT c.id AS codigo, c.nombre_completo, p.id AS prestamo_id, p.saldo_pendiente, p.estado,
            DATE_FORMAT(p.fecha_desembolso, '%Y-%m-%d') AS desembolso,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
             WHERE pg.prestamo_id=p.id AND pg.deleted_at IS NULL AND DATE(pg.fecha_pago)=?) AS pago_nube_27
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL
     WHERE c.deleted_at IS NULL AND p.estado IN ('Activo','Pagado')
     ORDER BY FIELD(p.estado,'Activo','Pagado'), p.fecha_desembolso DESC`,
    [FECHA]
  );
  const byNube = new Map();
  for (const r of nube) {
    const k = String(r.codigo).toUpperCase();
    if (!byNube.has(k)) byNube.set(k, r);
  }

  const ok = [];
  const no = [];
  const ignorados_nuevo = [];

  for (const [code, list] of byCode) {
    const pagoForm = r2(list.reduce((s, x) => s + x.pago, 0));
    const last = list[list.length - 1];
    const saldoForm = last.saldo_form;
    const n = byNube.get(code);

    if (NUEVOS_IGNORAR.has(code) && saldoForm != null && saldoForm <= TOL) {
      ignorados_nuevo.push({
        codigo: code,
        nombre: n?.nombre_completo || list[0].nombre,
        motivo: 'prestamo_nuevo_ignora_liquidacion_vieja',
        saldo_nube: n ? Number(n.saldo_pendiente) : null,
        pago_form: pagoForm,
        saldo_form: saldoForm,
      });
      continue;
    }

    if (!n) {
      no.push({
        codigo: code,
        nombre: list[0].nombre,
        pago_form: pagoForm,
        saldo_form: saldoForm,
        motivo: 'sin_prestamo',
      });
      continue;
    }

    const saldoNube = Number(n.saldo_pendiente);
    const pagoNube = Number(n.pago_nube_27 || 0);
    const saldoMatch = saldoForm != null && Math.abs(saldoNube - saldoForm) <= TOL;
    const pagoMatch = Math.abs(pagoNube - pagoForm) <= TOL;

    const row = {
      codigo: code,
      nombre: n.nombre_completo,
      estado: n.estado,
      pago_form: pagoForm,
      pago_nube_27: pagoNube,
      saldo_form: saldoForm,
      saldo_nube: saldoNube,
      saldo_ok: saldoMatch,
      pago_ok: pagoMatch,
      cuadra: saldoMatch && pagoMatch,
    };

    if (row.cuadra) ok.push(row);
    else no.push({ ...row, motivo: !saldoMatch && !pagoMatch ? 'saldo_y_pago' : !saldoMatch ? 'saldo' : 'pago' });
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      ok.map((r) => ({
        codigo: r.codigo,
        nombre: r.nombre,
        estado: r.estado,
        pago_form: r.pago_form,
        pago_nube_27: r.pago_nube_27,
        saldo_form: r.saldo_form,
        saldo_nube: r.saldo_nube,
      }))
    ),
    'Cuadran'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(no.length ? no : [{ ok: 1 }]), 'No_cuadran');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(ignorados_nuevo.length ? ignorados_nuevo : [{ ok: 1 }]),
    'Ignorados_nuevos'
  );
  const out = path.join(ROOT, 'Revision_cobros_27_vs_saldos.xlsx');
  XLSX.writeFile(wb, out);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(out)));
  } catch (_) {}

  console.log(
    JSON.stringify(
      {
        total_clientes_27: byCode.size,
        cuadran: ok.length,
        no_cuadran: no.length,
        ignorados_nuevos: ignorados_nuevo.length,
        no,
        ignorados_nuevo,
        out,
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
