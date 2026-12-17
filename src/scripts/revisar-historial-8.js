/**
 * Historial form + nube de los 8 que no cuadran el 27.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { pool, query } = require('../config/db');

const ROOT = path.join(__dirname, '../../..');
const COBROS = path.join(ROOT, 'Cobros formulario.xlsx');
const CODES = ['CC-235', 'CC-179', 'CC-16', 'CC-8', 'CC-11', 'CC-58', 'CC-68', 'CC-133'];

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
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

function analizarCadena(form) {
  const rows = [...form].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  const notas = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.saldo == null || r.pago == null) {
      notas.push(`${r.fecha}: sin saldo/pago`);
      continue;
    }
    if (i === 0) {
      notas.push(`${r.fecha}: pago ${r.pago} → saldo ${r.saldo} (antes≈${r.saldo + r.pago})`);
      continue;
    }
    const prev = rows[i - 1];
    const esperado = prev.saldo != null ? prev.saldo - r.pago : null;
    const ok = esperado != null && Math.abs(esperado - r.saldo) <= 2;
    const gap = prev.saldo != null ? prev.saldo - r.saldo : null;
    notas.push(
      `${r.fecha}: pago ${r.pago} → saldo ${r.saldo}` +
        (ok
          ? ` OK (prev ${prev.saldo} - ${r.pago})`
          : ` ROTO (esperado ${esperado}, gap vs prev=${gap})`)
    );
  }
  return { rows, notas };
}

(async () => {
  const cob = XLSX.utils.sheet_to_json(
    XLSX.readFile(COBROS, { cellDates: true }).Sheets['Respuestas de formulario 1'],
    { defval: '', raw: true }
  );

  const byForm = new Map();
  for (const r of cob) {
    const code = codigoDe(r['ID del Cliente']);
    if (!CODES.includes(code)) continue;
    if (!byForm.has(code)) byForm.set(code, []);
    byForm.get(code).push({
      fecha: fechaISO(r.Timestamp),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: num(r['Pago: '] ?? r['Pago:']),
      saldo: num(r['Saldo: '] ?? r['Saldo:']),
      usuario: r.Usuario,
      obs: r.Obs || r.Observaciones || '',
    });
  }

  const out = [];
  for (const code of CODES) {
    const form = byForm.get(code) || [];
    const { rows, notas } = analizarCadena(form);

    const prestamos = await query(
      `SELECT p.id AS prestamo_id, p.saldo_pendiente, p.estado,
              DATE_FORMAT(p.fecha_desembolso,'%Y-%m-%d') AS desembolso,
              c.nombre_completo
       FROM Clientes c
       JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL
       WHERE c.id=? AND c.deleted_at IS NULL
       ORDER BY FIELD(p.estado,'Activo','Pagado'), p.fecha_desembolso DESC`,
      [code]
    );
    const p = prestamos[0];
    const pagos = p
      ? await query(
          `SELECT DATE_FORMAT(fecha_pago,'%Y-%m-%d') AS fecha, monto_pagado, registrado_por_admin
           FROM Pagos WHERE prestamo_id=? AND deleted_at IS NULL
           ORDER BY fecha_pago, id`,
          [p.prestamo_id]
        )
      : [];

    const del27 = rows.filter((x) => x.fecha === '2026-07-27');
    const last27 = del27[del27.length - 1];
    const prevAntes27 = [...rows].filter((x) => x.fecha < '2026-07-27').pop();

    let diagnostico = '';
    if (!p) diagnostico = 'SIN_PRESTAMO';
    else if (!last27) diagnostico = 'SIN_COBRO_27_EN_FORM';
    else {
      const saldoNube = Number(p.saldo_pendiente);
      const pagoForm27 = del27.reduce((s, x) => s + (x.pago || 0), 0);
      const pagoNube27 = pagos
        .filter((x) => x.fecha === '2026-07-27')
        .reduce((s, x) => s + Number(x.monto_pagado), 0);
      const saldoForm = last27.saldo;
      const cadenaOk =
        prevAntes27 &&
        last27.pago != null &&
        last27.saldo != null &&
        Math.abs(prevAntes27.saldo - last27.pago - last27.saldo) <= 2;

      if (Math.abs(saldoNube - saldoForm) <= 2 && Math.abs(pagoNube27 - pagoForm27) > 2) {
        diagnostico = `SALDO_OK_PAGO_DISTINTO (form ${pagoForm27} vs nube ${pagoNube27})`;
      } else if (Math.abs(saldoNube - saldoForm) <= 2 && Math.abs(pagoNube27 - pagoForm27) <= 2) {
        diagnostico = 'YA_CUADRA';
      } else if (cadenaOk && Math.abs(saldoNube - saldoForm) <= 2 && pagoNube27 === 0) {
        diagnostico = 'MISMO_CASO_MIGDALIA (saldo ya ok, falta registrar pago)';
      } else if (
        cadenaOk &&
        prevAntes27 &&
        Math.abs(saldoNube - prevAntes27.saldo) <= 2 &&
        pagoNube27 === 0
      ) {
        diagnostico = `APLICAR_PAGO (nube=saldo_antes ${prevAntes27.saldo}; tras pago → ${saldoForm})`;
      } else if (cadenaOk && pagoNube27 === 0) {
        const diff = saldoNube - saldoForm;
        diagnostico = `CADENA_FORM_OK pero saldo nube desfasado (nube ${saldoNube} vs form ${saldoForm}, diff ${diff})`;
      } else if (!cadenaOk) {
        diagnostico = 'CADENA_FORM_ROTA_O_SIN_PREVIO';
      } else {
        diagnostico = `REVISAR_MANUAL (nube ${saldoNube}, form ${saldoForm}, pagoNube27 ${pagoNube27})`;
      }
    }

    out.push({
      codigo: code,
      nombre: p?.nombre_completo || form[0]?.nombre,
      diagnostico,
      nube: p
        ? {
            estado: p.estado,
            saldo: Number(p.saldo_pendiente),
            desembolso: p.desembolso,
            pagos: pagos.map((x) => `${x.fecha}:${Number(x.monto_pagado)}`),
          }
        : null,
      form_cadena: notas,
      form_27: del27,
      form_prev_antes_27: prevAntes27 || null,
    });
  }

  const flatForm = [];
  const flatDiag = [];
  for (const o of out) {
    flatDiag.push({
      codigo: o.codigo,
      nombre: o.nombre,
      diagnostico: o.diagnostico,
      saldo_nube: o.nube?.saldo,
      estado: o.nube?.estado,
      pagos_nube: (o.nube?.pagos || []).join(' | '),
      form_prev: o.form_prev_antes_27
        ? `${o.form_prev_antes_27.fecha} pago ${o.form_prev_antes_27.pago} saldo ${o.form_prev_antes_27.saldo}`
        : '',
      form_27: o.form_27.map((x) => `pago ${x.pago} saldo ${x.saldo}`).join(' | '),
    });
    for (const f of o.form_cadena) {
      flatForm.push({ codigo: o.codigo, nombre: o.nombre, linea: f });
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(flatDiag), 'Diagnostico');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(flatForm), 'Historial_form');
  const outPath = path.join(ROOT, 'Historial_8_no_cuadran_27.xlsx');
  XLSX.writeFile(wb, outPath);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(outPath)));
  } catch (_) {}

  console.log(JSON.stringify({ out, outPath }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
