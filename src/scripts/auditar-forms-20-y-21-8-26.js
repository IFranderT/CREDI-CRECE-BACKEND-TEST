/**
 * Compara 20-8-26.xlsx y 21-8-26.xlsx vs pagos en nube (¿cuál está aplicado?).
 *   node src/scripts/auditar-forms-20-y-21-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const TOL = 1.01;
const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function esAlvaro(u) {
  const s = norm(u);
  return s.includes('ALVARO') || s.includes('ALBARO') || s.includes('COBRADOR 2');
}
function esAccner(u) {
  const s = norm(u);
  return s.includes('ACCNER') || s.includes('TURCIOS') || s.includes('VIELKA') || s.includes('COBRADOR 1');
}
function cobLabel(u) {
  if (esAccner(u)) return 'Accner';
  if (esAlvaro(u)) return 'Alvaro';
  return u || '?';
}

function loadForm(file, sheetHint) {
  const wb = XLSX.readFile(file, { raw: true, cellDates: true });
  const sheetName = sheetHint || wb.SheetNames[0];
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: null, raw: true });
  return raw
    .map((r, i) => {
      const id = Number(r['ID del Cliente']);
      const pago = money(r['Pago:'] ?? r['Pago: '] ?? 0);
      const saldo = money(r['Saldo:'] ?? r['Saldo: '] ?? NaN);
      const ts = r.Timestamp;
      const usuario = String(r.Usuario || '').trim();
      const renov = r['Datos de renovacion'] || r['Datos de renovación'] || null;
      return {
        fila: i + 2,
        id: Number.isFinite(id) ? id : null,
        codigo: Number.isFinite(id) && id > 0 ? `CC-${id}` : null,
        nombre: String(r['Nombre del Cliente'] || '').trim(),
        pago,
        saldo_form: saldo,
        usuario,
        cobrador: cobLabel(usuario),
        renov: renov && /renov/i.test(String(renov)) ? String(renov) : null,
        ts: ts ? String(ts) : null,
      };
    })
    .filter((r) => r.codigo && r.pago > 0 && String(r.ts) !== 'Total');
}

async function pagosDia(dia) {
  const { inicio, fin } = rangoDiaLocal(dia);
  return query(
    `SELECT c.id AS codigo, c.nombre_completo, pg.monto_pagado, pg.tipo_cobro,
            pg.cobrador_id, u.nombre_completo AS cobrador, pg.fecha_pago,
            p.saldo_pendiente, p.estado
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY c.id, pg.fecha_pago`,
    [inicio, fin]
  );
}

function matchFormVsPagos(form, pagosDiaMap, saldosActivos) {
  const detalle = [];
  for (const f of form) {
    const ya = pagosDiaMap.get(f.codigo) || [];
    const montoNube = money(ya.reduce((s, x) => s + Number(x.monto_pagado), 0));
    const activo = saldosActivos.get(f.codigo);
    const salNube = activo ? money(activo.saldo_pendiente) : null;
    let estado;
    if (ya.length && Math.abs(montoNube - f.pago) <= TOL) {
      if (f.renov && activo && activo.renovacion_previa_id) estado = 'APLICADO_RENOV';
      else if (f.saldo_form === 0 && (activo?.estado === 'Pagado' || salNube === 0 || (activo && activo.renovacion_previa_id)))
        estado = 'APLICADO_LIQ_O_RENOV';
      else if (Number.isFinite(f.saldo_form) && salNube != null && Math.abs(f.saldo_form - salNube) <= TOL)
        estado = 'APLICADO_CALZA';
      else if (ya.some((x) => String(x.tipo_cobro || '').toLowerCase() === 'renovacion'))
        estado = 'APLICADO_RENOV';
      else estado = 'APLICADO_MONTO_OK_SALDO_DIFF';
    } else if (ya.length) {
      estado = `MONTO_DIFF nube=${montoNube}`;
    } else if (activo && Number.isFinite(f.saldo_form)) {
      const post = money(Math.max(0, salNube - f.pago));
      estado = Math.abs(f.saldo_form - post) <= TOL ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
    } else {
      estado = 'PENDIENTE';
    }
    detalle.push({
      codigo: f.codigo,
      nombre: f.nombre,
      cobrador: f.cobrador,
      pago: f.pago,
      saldo_form: f.saldo_form,
      saldo_nube: salNube,
      monto_nube_dia: montoNube,
      renov: !!f.renov,
      estado,
    });
  }
  return detalle;
}

(async () => {
  const form20 = loadForm(path.join(__dirname, '../../../20-8-26.xlsx'));
  const form21 = loadForm(path.join(__dirname, '../../../21-8-26.xlsx'), 'Respuestas de formulario 1');

  const pagos20 = await pagosDia('2026-08-20');
  const pagos21 = await pagosDia('2026-08-21');

  const map20 = new Map();
  for (const p of pagos20) {
    if (!map20.has(p.codigo)) map20.set(p.codigo, []);
    map20.get(p.codigo).push(p);
  }
  const map21 = new Map();
  for (const p of pagos21) {
    if (!map21.has(p.codigo)) map21.set(p.codigo, []);
    map21.get(p.codigo).push(p);
  }

  const activos = await query(`
    SELECT c.id AS codigo, p.saldo_pendiente, p.estado, p.renovacion_previa_id
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);
  const saldos = new Map(activos.map((a) => [a.codigo, a]));
  // también incluir liquidados recientes por si el activo ya renovó
  const todosActivosORecientes = await query(`
    SELECT c.id AS codigo, p.saldo_pendiente, p.estado, p.renovacion_previa_id, p.fecha_desembolso
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.deleted_at IS NULL
      AND (p.estado = 'Activo' OR DATE(p.fecha_desembolso) >= '2026-08-19')
    ORDER BY p.fecha_desembolso DESC
  `);
  for (const a of todosActivosORecientes) {
    if (!saldos.has(a.codigo) || a.estado === 'Activo') saldos.set(a.codigo, a);
  }

  const d20vs20 = matchFormVsPagos(form20, map20, saldos);
  const d20vs21 = matchFormVsPagos(form20, map21, saldos);
  const d21vs21 = matchFormVsPagos(form21, map21, saldos);
  const d21vs20 = matchFormVsPagos(form21, map20, saldos);

  const count = (arr, pred) => arr.filter(pred).length;
  const isAplicado = (e) => String(e.estado).startsWith('APLICADO');
  const isPend = (e) => String(e.estado).startsWith('PENDIENTE');

  // Cruce: filas del form20 que están en form21 (mismo código+monto)
  const key = (r) => `${r.codigo}|${r.pago}`;
  const set21 = new Set(form21.map(key));
  const set20 = new Set(form20.map(key));
  const solape = form20.filter((r) => set21.has(key(r)));

  // Pagos nube 20/21 que no están en ningún form
  const formCodigosPago = (form) => {
    const m = new Map();
    for (const f of form) m.set(f.codigo, (m.get(f.codigo) || 0) + f.pago);
    return m;
  };
  const f20m = formCodigosPago(form20);
  const f21m = formCodigosPago(form21);

  const extras20 = [...map20.entries()]
    .filter(([cod, rows]) => {
      const m = money(rows.reduce((s, x) => s + Number(x.monto_pagado), 0));
      const en20 = f20m.has(cod) && Math.abs(f20m.get(cod) - m) <= TOL;
      const en21 = f21m.has(cod) && Math.abs(f21m.get(cod) - m) <= TOL;
      return !en20 && !en21;
    })
    .map(([cod, rows]) => ({
      codigo: cod,
      nombre: rows[0].nombre_completo,
      monto: money(rows.reduce((s, x) => s + Number(x.monto_pagado), 0)),
      cobrador: rows[0].cobrador,
      dia: '20',
    }));

  const extras21 = [...map21.entries()]
    .filter(([cod, rows]) => {
      const m = money(rows.reduce((s, x) => s + Number(x.monto_pagado), 0));
      const en20 = f20m.has(cod) && Math.abs(f20m.get(cod) - m) <= TOL;
      const en21 = f21m.has(cod) && Math.abs(f21m.get(cod) - m) <= TOL;
      return !en20 && !en21;
    })
    .map(([cod, rows]) => ({
      codigo: cod,
      nombre: rows[0].nombre_completo,
      monto: money(rows.reduce((s, x) => s + Number(x.monto_pagado), 0)),
      cobrador: rows[0].cobrador,
      dia: '21',
    }));

  const cierres = await query(
    `SELECT u.nombre_completo, DATE(cc.fecha_cierre) AS dia, cc.monto_efectivo, cc.transacciones
     FROM Cierre_Caja cc
     LEFT JOIN Usuarios u ON u.id = cc.cobrador_id
     WHERE cc.deleted_at IS NULL AND DATE(cc.fecha_cierre) IN ('2026-08-20','2026-08-21')
     ORDER BY cc.fecha_cierre, u.nombre_completo`
  );

  const porCob = (form) => {
    const o = {};
    for (const f of form) {
      if (!o[f.cobrador]) o[f.cobrador] = { n: 0, monto: 0, renov: 0 };
      o[f.cobrador].n += 1;
      o[f.cobrador].monto += f.pago;
      if (f.renov) o[f.cobrador].renov += 1;
    }
    for (const k of Object.keys(o)) o[k].monto = money(o[k].monto);
    return o;
  };

  const resumen = {
    form_20: {
      filas: form20.length,
      monto: money(form20.reduce((s, f) => s + f.pago, 0)),
      por_cobrador: porCob(form20),
      vs_nube_20: {
        aplicados: count(d20vs20, isAplicado),
        pendientes: count(d20vs20, isPend),
        otros: count(d20vs20, (e) => !isAplicado(e) && !isPend(e)),
      },
      vs_nube_21: {
        aplicados: count(d20vs21, isAplicado),
        pendientes: count(d20vs21, isPend),
      },
    },
    form_21: {
      filas: form21.length,
      monto: money(form21.reduce((s, f) => s + f.pago, 0)),
      por_cobrador: porCob(form21),
      vs_nube_21: {
        aplicados: count(d21vs21, isAplicado),
        pendientes: count(d21vs21, isPend),
        otros: count(d21vs21, (e) => !isAplicado(e) && !isPend(e)),
      },
      vs_nube_20: {
        aplicados: count(d21vs20, isAplicado),
        pendientes: count(d21vs20, isPend),
      },
    },
    nube: {
      dia_20: {
        pagos: pagos20.length,
        monto: money(pagos20.reduce((s, p) => s + Number(p.monto_pagado), 0)),
      },
      dia_21: {
        pagos: pagos21.length,
        monto: money(pagos21.reduce((s, p) => s + Number(p.monto_pagado), 0)),
      },
    },
    solape_mismo_codigo_monto: solape.length,
    cierres,
    veredicto:
      count(d20vs20, isAplicado) >= form20.length - 1 && count(d21vs21, isPend) === form21.length
        ? 'Form 20 APLICADO completo; form 21 PENDIENTE (no aplicado)'
        : count(d21vs21, isAplicado) >= form21.length - 1 && count(d20vs20, isPend) > 5
          ? 'Form 21 APLICADO; form 20 incompleto/otro'
          : 'Ver detalle (mixto o descuadres)',
  };

  const pend21 = d21vs21.filter((e) => !isAplicado(e));
  const noCalza20 = d20vs20.filter((e) => !isAplicado(e));
  const saldoDiff20 = d20vs20.filter((e) => e.estado === 'APLICADO_MONTO_OK_SALDO_DIFF');

  const out = path.join(__dirname, '../../../Auditoria_20_vs_21_8-26.xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d20vs20), 'Form20_vs_Nube20');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d21vs21), 'Form21_vs_Nube21');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(pend21.length ? pend21 : [{ info: 'ninguno' }]),
    'Form21_pendientes'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      [...extras20, ...extras21].length ? [...extras20, ...extras21] : [{ info: 'ninguno' }]
    ),
    'Extras_nube'
  );
  XLSX.writeFile(wb, out);

  console.log(JSON.stringify({
    resumen,
    form20_no_aplicados: noCalza20,
    form20_saldo_diff: saldoDiff20,
    form21_pendientes: pend21,
    extras_nube: [...extras20, ...extras21],
    solape_ejemplos: solape.slice(0, 5),
    excel: out,
  }, null, 2));

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
