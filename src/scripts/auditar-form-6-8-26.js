/**
 * Auditoría 6-8-26.xlsx vs nube (pagos, saldos). Solo lectura — no aplica nada.
 *
 *   node src/scripts/auditar-form-6-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../6-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Auditoria_cobros_6-8-26.xlsx');
const TOL = 1.01;
const DIA = '2026-08-06';

const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

const money = (n) => Number(Number(n || 0).toFixed(2));

function pickId(r) {
  return r['ID del Cliente'] ?? r['ID del cliente'] ?? r.ID ?? r.Id ?? r['Codigo'] ?? r.No ?? null;
}

async function main() {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheetName =
    wb.SheetNames.find((n) => /respuesta|formulario|hoja/i.test(n)) || wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: null, raw: true });

  console.log('Hojas:', wb.SheetNames);
  console.log('Hoja:', sheetName, 'filas brutas:', rows.length);
  if (rows[0]) console.log('Columnas:', Object.keys(rows[0]));

  const pagosForm = rows
    .map((r, i) => ({
      i: i + 1,
      ts: r.Timestamp || r.Marca || null,
      nombre: String(r['Nombre del Cliente'] || r.Nombre || r.Cliente || '').trim(),
      pago: Number(r['Pago: '] ?? r['Pago:'] ?? r.Pago ?? r.pago ?? 0),
      saldo_form: Number(r['Saldo: '] ?? r['Saldo:'] ?? r.Saldo ?? r.saldo ?? NaN),
      usuario: String(r.Usuario || r.usuario || '').trim(),
      id_form: pickId(r),
      obs: r.Observaciones || r.observaciones || null,
    }))
    .filter((p) => p.pago > 0 || (p.nombre && String(p.nombre).trim()));

  const cloud = await query(`
    SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.monto_desembolsado,
           p.estado, p.fecha_desembolso
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Activo', 'Pagado', 'Cerrado por Renovación')
  `);

  const byCodigo = new Map();
  const byName = new Map();
  const pushCodigo = (key, row) => {
    const prev = byCodigo.get(key);
    if (!prev || (prev.estado !== 'Activo' && row.estado === 'Activo')) byCodigo.set(key, row);
  };
  for (const c of cloud) {
    pushCodigo(String(c.codigo).toUpperCase(), c);
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      pushCodigo(String(Number(m[1])), c);
      pushCodigo(`CC-${Number(m[1])}`, c);
    }
    const k = norm(c.nombre_completo);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(c);
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  console.log('Ventana Managua', DIA, { inicio, fin });

  const pagosYa = await query(
    `SELECT pg.id AS pago_id, pg.prestamo_id, pg.monto_pagado, pg.registrado_por_admin,
            pg.cobrador_id, pg.fecha_pago, c.id AS codigo, c.nombre_completo,
            u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin]
  );

  const pagosPorPrestamo = new Map();
  for (const p of pagosYa) {
    if (!pagosPorPrestamo.has(p.prestamo_id)) pagosPorPrestamo.set(p.prestamo_id, []);
    pagosPorPrestamo.get(p.prestamo_id).push(p);
  }

  const enFormCodigos = new Set(
    pagosForm
      .map((p) => (p.id_form != null && p.id_form !== '' ? Number(p.id_form) : null))
      .filter((n) => Number.isFinite(n))
  );
  const nubeNoEnForm = [];
  for (const pg of pagosYa) {
    const m = String(pg.codigo).match(/(\d+)/);
    const num = m ? Number(m[1]) : null;
    if (num != null && enFormCodigos.has(num)) continue;
    const hit = pagosForm.some((f) => norm(f.nombre) && norm(f.nombre) === norm(pg.nombre_completo));
    if (hit) continue;
    nubeNoEnForm.push({
      codigo: pg.codigo,
      nombre: pg.nombre_completo,
      pago: money(pg.monto_pagado),
      fecha_pago: pg.fecha_pago,
      cobrador: pg.cobrador_email || pg.cobrador_nombre,
      admin: Number(pg.registrado_por_admin) === 1 ? 'SI' : 'NO',
    });
  }

  const detalle = [];
  const seenPrestamo = new Map();
  let calzan = 0;
  let descuadres = 0;
  let noMatch = 0;
  let liq = 0;
  let yaAplicados = 0;
  let yaMontoOk = 0;
  let sumPago = 0;
  let sumPagoYaNubeMatch = 0;

  for (const p of pagosForm) {
    let match = null;
    if (p.id_form != null && String(p.id_form).trim() !== '') {
      const keys = [
        String(p.id_form).toUpperCase(),
        String(Number(p.id_form)),
        `CC-${Number(p.id_form)}`,
        `CC-${p.id_form}`,
      ];
      for (const k of keys) {
        if (byCodigo.has(k)) {
          match = byCodigo.get(k);
          break;
        }
      }
    }
    if (!match && p.nombre) {
      const nn = norm(p.nombre);
      const cands = byName.get(nn) || [];
      const activos = cands.filter((c) => c.estado === 'Activo');
      const poolC = activos.length ? activos : cands;
      if (poolC.length === 1) match = poolC[0];
      else if (poolC.length > 1) match = poolC[0];
      else {
        for (const [k, arr] of byName) {
          if (k.includes(nn) || nn.includes(k)) {
            match = arr.find((x) => x.estado === 'Activo') || arr[0];
            break;
          }
        }
      }
    }

    if (!match) {
      noMatch += 1;
      sumPago += money(p.pago);
      detalle.push({
        fila: p.i,
        id_form: p.id_form,
        nombre_form: p.nombre,
        pago_form: money(p.pago),
        saldo_form: Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null,
        usuario_form: p.usuario,
        obs: p.obs,
        resultado: 'NO_EN_NUBE',
        calza: false,
        nota: 'No se encontró cliente/préstamo en nube',
      });
      continue;
    }

    const saldoNube = money(match.saldo_pendiente);
    const pago = money(p.pago);
    const saldoForm = Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null;
    sumPago += pago;

    const pagosDia = pagosPorPrestamo.get(match.prestamo_id) || [];
    const pagoNube = pagosDia.find((x) => Math.abs(money(x.monto_pagado) - pago) <= TOL) || pagosDia[0] || null;
    const montoNube = pagoNube ? money(pagoNube.monto_pagado) : null;
    const yaEnNube = pagosDia.length > 0;

    if (yaEnNube) yaAplicados += 1;

    const keyP = match.prestamo_id;
    seenPrestamo.set(keyP, (seenPrestamo.get(keyP) || 0) + 1);

    let calza = false;
    let resultado = '';
    let nota = '';
    let deltaSaldo = null;
    let deltaPago = null;
    let saldoTrasEsperado = null;
    let liquidacion = false;

    if (yaEnNube) {
      deltaPago = montoNube != null ? money(montoNube - pago) : null;
      const montoOk = montoNube != null && Math.abs(montoNube - pago) <= TOL;
      if (montoOk) {
        yaMontoOk += 1;
        sumPagoYaNubeMatch += montoNube;
      }
      deltaSaldo = saldoForm != null ? money(saldoNube - saldoForm) : null;
      const saldoOk =
        saldoForm == null ||
        Math.abs(saldoNube - saldoForm) <= TOL ||
        (saldoForm <= TOL && (saldoNube <= TOL || match.estado === 'Pagado'));
      liquidacion = match.estado === 'Pagado' || saldoNube <= TOL || (saldoForm != null && saldoForm <= TOL);
      calza = montoOk && saldoOk;
      if (calza) {
        resultado = liquidacion ? 'YA_APLICADO_CALZA_LIQ' : 'YA_APLICADO_CALZA';
        nota = 'OK: pago en nube el 6-ago y saldo post-pago cuadra con form';
      } else if (!montoOk && !saldoOk) {
        resultado = 'YA_APLICADO_DESCUADRE_PAGO_Y_SALDO';
        nota = `Pago nube ${montoNube} vs form ${pago}; saldo nube ${saldoNube} vs form ${saldoForm}`;
      } else if (!montoOk) {
        resultado = 'YA_APLICADO_DESCUADRE_MONTO';
        nota = `Pago nube ${montoNube} ≠ form ${pago}`;
      } else {
        resultado = 'YA_APLICADO_DESCUADRE_SALDO';
        nota = `Saldo nube ${saldoNube} ≠ form ${saldoForm} (post-pago esperado)`;
      }
    } else {
      saldoTrasEsperado = money(Math.max(0, saldoNube - pago));
      liquidacion = pago + 0.01 >= saldoNube;
      deltaSaldo = saldoForm != null ? money(saldoTrasEsperado - saldoForm) : null;
      const calzaSaldo =
        liquidacion || saldoForm == null || Math.abs(saldoTrasEsperado - saldoForm) <= TOL;
      const calzaSiFormAntes =
        saldoForm != null && Math.abs(money(saldoForm - pago) - 0) <= TOL && liquidacion;
      calza = (calzaSaldo || calzaSiFormAntes) && match.estado === 'Activo';
      if (match.estado !== 'Activo') {
        calza = false;
        resultado = 'NO_APLICADO_ESTADO_' + match.estado;
        nota = `Préstamo ${match.estado}; no se puede aplicar cobro sin activo`;
      } else if (calza) {
        resultado = liquidacion ? 'CALZA_LISTO_LIQUIDACION' : 'CALZA_LISTO_APLICAR';
        nota = 'OK (aún no en nube el 6-ago): saldo − pago ≈ form';
      } else {
        resultado = 'DESCUADRE_NO_APLICADO';
        nota = `Tras pago quedaría ${saldoTrasEsperado}; form dice ${saldoForm}. Dif ${deltaSaldo}`;
      }
    }

    if (calza) calzan += 1;
    else descuadres += 1;
    if (liquidacion) liq += 1;

    detalle.push({
      fila: p.i,
      id_form: p.id_form,
      codigo_nube: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      nombres_coinciden:
        norm(p.nombre) === norm(match.nombre_completo) ||
        norm(match.nombre_completo).includes(norm(p.nombre))
          ? 'SI'
          : 'REVISAR',
      cobrador_asignado: match.cobrador_email || match.cobrador_nombre,
      usuario_form: p.usuario,
      obs: p.obs,
      estado_prestamo: match.estado,
      saldo_nube_hoy: saldoNube,
      pago_form: pago,
      pago_nube_6ago: montoNube,
      delta_pago: deltaPago,
      saldo_form: saldoForm,
      saldo_tras_si_aplica: yaEnNube ? saldoNube : saldoTrasEsperado,
      delta_saldo_vs_form: deltaSaldo,
      liquidacion: liquidacion ? 'SI' : 'NO',
      ya_en_nube_6ago: yaEnNube ? 'SI' : 'NO',
      n_pagos_nube_prestamo_dia: pagosDia.length,
      n_veces_en_form: seenPrestamo.get(keyP),
      resultado,
      calza,
      nota,
    });
  }

  const dups = [...seenPrestamo.entries()].filter(([, n]) => n > 1);

  const byUsuario = {};
  for (const d of detalle) {
    const u = d.usuario_form || '(sin usuario)';
    if (!byUsuario[u]) byUsuario[u] = { n: 0, sum: 0, calzan: 0, descuadres: 0, pendientes: 0, ya: 0 };
    byUsuario[u].n += 1;
    byUsuario[u].sum += Number(d.pago_form || 0);
    if (d.calza) byUsuario[u].calzan += 1;
    else byUsuario[u].descuadres += 1;
    if (String(d.resultado || '').startsWith('CALZA_LISTO')) byUsuario[u].pendientes += 1;
    if (String(d.resultado || '').startsWith('YA_APLICADO')) byUsuario[u].ya += 1;
  }

  const sumNubeDia = money(pagosYa.reduce((s, x) => s + Number(x.monto_pagado), 0));
  const pendientes = detalle.filter((d) => String(d.resultado || '').startsWith('CALZA_LISTO'));
  const yaOk = detalle.filter((d) => String(d.resultado || '').startsWith('YA_APLICADO_CALZA'));
  const problematicos = detalle.filter((d) => !d.calza);

  const resumen = {
    archivo: '6-8-26.xlsx',
    hoja: sheetName,
    dia: DIA,
    ventana_inicio: inicio,
    ventana_fin: fin,
    filas_form_con_dato: pagosForm.length,
    filas_con_pago_gt0: pagosForm.filter((p) => p.pago > 0).length,
    sum_pagos_form: money(sumPago),
    calzan,
    descuadres,
    no_en_nube: noMatch,
    liquidaciones_detectadas: liq,
    form_rows_ya_en_nube_6ago: yaAplicados,
    form_rows_monto_ok_nube: yaMontoOk,
    form_rows_ya_calzan: yaOk.length,
    pagos_registrados_nube_6ago: pagosYa.length,
    sum_pagos_nube_6ago: sumNubeDia,
    sum_pagos_form_que_match_nube: money(sumPagoYaNubeMatch),
    dups_prestamo_en_form: dups.length,
    cobros_nube_sin_match_form: nubeNoEnForm.length,
    sum_nube_sin_form: money(nubeNoEnForm.reduce((s, x) => s + Number(x.pago), 0)),
    listo_todo_coincide: descuadres === 0 && noMatch === 0 && nubeNoEnForm.length === 0,
    pendientes_de_aplicar: pendientes.length,
    sum_pendiente_aplicar: money(pendientes.reduce((s, d) => s + Number(d.pago_form || 0), 0)),
  };

  const xwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(detalle), 'Detalle');
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      Object.entries(byUsuario).map(([u, v]) => ({
        usuario: u,
        n: v.n,
        sum: money(v.sum),
        calzan: v.calzan,
        descuadres: v.descuadres,
        ya_en_nube: v.ya,
        pendientes: v.pendientes,
      }))
    ),
    'Por_usuario'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      problematicos.length ? problematicos : [{ ok: 1, msg: 'Sin descuadres' }]
    ),
    'Descuadres'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      pendientes.length
        ? pendientes
        : [{ ok: 1, msg: 'Nada pendiente (todo ya en nube o con descuadre)' }]
    ),
    'Pendiente_aplicar'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      nubeNoEnForm.length ? nubeNoEnForm : [{ ok: 1, msg: 'Ningún cobro nube sin form' }]
    ),
    'Nube_sin_form'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      pagosYa.map((p) => ({
        codigo: p.codigo,
        nombre: p.nombre_completo,
        monto: money(p.monto_pagado),
        fecha_pago: p.fecha_pago,
        cobrador: p.cobrador_email || p.cobrador_nombre,
        admin: Number(p.registrado_por_admin) === 1 ? 'SI' : 'NO',
      }))
    ),
    'Nube_todos_6ago'
  );
  XLSX.writeFile(xwb, OUT);

  console.log(
    JSON.stringify(
      {
        ...resumen,
        por_usuario: byUsuario,
        dups: dups.map(([id, n]) => ({ prestamo_id: id, veces: n })),
        descuadres_detalle: problematicos.map((d) => ({
          fila: d.fila,
          codigo: d.codigo_nube || d.id_form,
          nombre: d.nombre_form,
          pago_form: d.pago_form,
          pago_nube: d.pago_nube_6ago,
          saldo_nube: d.saldo_nube_hoy,
          saldo_form: d.saldo_form,
          usuario: d.usuario_form,
          resultado: d.resultado,
          nota: d.nota,
          obs: d.obs,
        })),
        pendientes_muestra: pendientes.map((d) => ({
          codigo: d.codigo_nube,
          nombre: d.nombre_form,
          pago: d.pago_form,
          saldo_form: d.saldo_form,
          saldo_nube: d.saldo_nube_hoy,
          usuario: d.usuario_form,
          liq: d.liquidacion,
        })),
        nube_sin_form: nubeNoEnForm,
        excel: OUT,
      },
      null,
      2
    )
  );

  await pool.end();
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
