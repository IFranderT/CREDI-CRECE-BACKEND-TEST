/**
 * Solo auditoría (sin aplicar): 4-8-26.xlsx vs saldos actuales en nube.
 * node src/scripts/auditar-form-4-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const FILE = path.join(__dirname, '../../../4-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Auditoria_cobros_4-8-26.xlsx');
const TOL = 1.01;
const DIA = '2026-08-04';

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
    wb.SheetNames.find((n) => /respuesta|formulario/i.test(n)) || wb.SheetNames[0];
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
    .filter((p) => p.pago > 0 || p.nombre);

  const cloud = await query(`
    SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.monto_desembolsado,
           p.estado, p.fecha_desembolso
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);

  const byCodigo = new Map();
  const byName = new Map();
  for (const c of cloud) {
    byCodigo.set(String(c.codigo).toUpperCase(), c);
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      byCodigo.set(String(Number(m[1])), c);
      byCodigo.set(`CC-${Number(m[1])}`, c);
    }
    const k = norm(c.nombre_completo);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(c);
  }

  const pagosYa = await query(`
    SELECT pg.prestamo_id, pg.monto_pagado, c.id AS codigo, c.nombre_completo, pg.registrado_por_admin
    FROM Pagos pg
    JOIN Prestamos p ON p.id = pg.prestamo_id
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE pg.deleted_at IS NULL
      AND pg.fecha_pago >= '2026-08-04 00:00:00'
      AND pg.fecha_pago < '2026-08-05 00:00:00'
  `);
  const yaByPrestamo = new Map(pagosYa.map((p) => [p.prestamo_id, p]));
  const yaByCodigo = new Map();
  for (const p of pagosYa) {
    yaByCodigo.set(String(p.codigo).toUpperCase(), p);
    const m = String(p.codigo).match(/(\d+)/);
    if (m) yaByCodigo.set(String(Number(m[1])), p);
  }

  const detalle = [];
  const seenPrestamo = new Map(); // detect dups in form
  let calzan = 0;
  let descuadres = 0;
  let noMatch = 0;
  let liq = 0;
  let yaAplicados = 0;
  let dupsForm = 0;
  let sumPago = 0;
  let sumDescuadreAbs = 0;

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
      if (cands.length === 1) match = cands[0];
      else if (cands.length > 1) match = cands[0];
      else {
        for (const [k, arr] of byName) {
          if (k.includes(nn) || nn.includes(k)) {
            match = arr[0];
            break;
          }
        }
      }
    }

    if (!match) {
      noMatch += 1;
      detalle.push({
        fila: p.i,
        id_form: p.id_form,
        nombre_form: p.nombre,
        pago: money(p.pago),
        saldo_form: Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null,
        usuario: p.usuario,
        resultado: 'NO_EN_NUBE',
        calza: false,
        nota: 'No se encontró cliente/préstamo activo',
      });
      continue;
    }

    const saldoNube = money(match.saldo_pendiente);
    const pago = money(p.pago);
    const saldoForm = Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null;
    const saldoTras = money(Math.max(0, saldoNube - pago));
    const liquidacion = pago + 0.01 >= saldoNube;
    // Form: "Saldo" = lo que quedaría después del pago
    const deltaSaldo = saldoForm != null ? money(saldoTras - saldoForm) : null;
    const calzaSaldo =
      liquidacion ||
      saldoForm == null ||
      Math.abs(saldoTras - saldoForm) <= TOL ||
      Math.abs(saldoNube - saldoForm) <= TOL; // por si el form anota saldo antes

    // También aceptar si form pone saldo de antes y pago cuadra: saldo_form - pago ≈ 0 liquidacion
    const calzaAlt =
      saldoForm != null && Math.abs(money(saldoForm - pago) - 0) <= TOL && liquidacion
        ? true
        : false;

    const calza = (calzaSaldo || calzaAlt) && match.estado === 'Activo';

    const ya = yaByPrestamo.get(match.prestamo_id) || yaByCodigo.get(String(Number(String(match.codigo).match(/\d+/)?.[0] || '')));
    if (ya) yaAplicados += 1;

    const keyP = match.prestamo_id;
    if (seenPrestamo.has(keyP)) {
      dupsForm += 1;
    }
    seenPrestamo.set(keyP, (seenPrestamo.get(keyP) || 0) + 1);

    sumPago += pago;
    if (!calza) {
      descuadres += 1;
      if (deltaSaldo != null) sumDescuadreAbs += Math.abs(deltaSaldo);
    } else calzan += 1;
    if (liquidacion) liq += 1;

    detalle.push({
      fila: p.i,
      id_form: p.id_form,
      codigo_nube: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      cobrador: match.cobrador_email || match.cobrador_nombre,
      usuario_form: p.usuario,
      estado: match.estado,
      saldo_nube_hoy: saldoNube,
      pago_form: pago,
      saldo_form: saldoForm,
      saldo_tras_si_aplica: saldoTras,
      delta_saldo_tras_vs_form: deltaSaldo,
      liquidacion: liquidacion ? 'SI' : 'NO',
      ya_pago_4ago_nube: ya ? money(ya.monto_pagado) : null,
      n_veces_en_form: seenPrestamo.get(keyP),
      resultado: !match
        ? 'NO_EN_NUBE'
        : ya
          ? calza
            ? 'YA_APLICADO_Y_CALZA'
            : 'YA_APLICADO_DESCUADRE'
          : calza
            ? liquidacion
              ? 'CALZA_LIQUIDACION'
              : 'CALZA'
            : 'DESCUADRE',
      calza,
      nota: !calza
        ? `Tras pago quedaría ${saldoTras}; form dice ${saldoForm}. Dif ${deltaSaldo}`
        : liquidacion
          ? 'Liquidación (pago cubre saldo nube)'
          : 'OK: nube − pago ≈ saldo form',
    });
  }

  // Dups list
  const dups = [...seenPrestamo.entries()].filter(([, n]) => n > 1);

  const byUsuario = {};
  for (const d of detalle) {
    const u = d.usuario_form || '(sin usuario)';
    if (!byUsuario[u]) byUsuario[u] = { n: 0, sum: 0, calzan: 0, descuadres: 0 };
    byUsuario[u].n += 1;
    byUsuario[u].sum += Number(d.pago_form || 0);
    if (d.calza) byUsuario[u].calzan += 1;
    else byUsuario[u].descuadres += 1;
  }

  const resumen = {
    archivo: '4-8-26.xlsx',
    hoja: sheetName,
    dia: DIA,
    filas_con_pago: pagosForm.length,
    sum_pagos_form: money(sumPago),
    calzan,
    descuadres,
    no_en_nube: noMatch,
    liquidaciones_potencial: liq,
    ya_con_pago_4ago_en_nube: yaAplicados,
    dups_prestamo_en_form: dups.length,
    pagos_ya_en_nube_4ago: pagosYa.length,
    sum_pagos_ya_nube_4ago: money(pagosYa.reduce((s, x) => s + Number(x.monto_pagado), 0)),
    listo_para_aplicar: descuadres === 0 && noMatch === 0 && yaAplicados === 0,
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
      }))
    ),
    'Por_usuario'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      detalle.filter((d) => !d.calza).length
        ? detalle.filter((d) => !d.calza)
        : [{ ok: 1, msg: 'Sin descuadres' }]
    ),
    'Descuadres'
  );
  XLSX.writeFile(xwb, OUT);

  console.log(
    JSON.stringify(
      {
        ...resumen,
        por_usuario: byUsuario,
        dups: dups.map(([id, n]) => ({ prestamo_id: id, veces: n })),
        descuadres_detalle: detalle
          .filter((d) => !d.calza)
          .map((d) => ({
            fila: d.fila,
            codigo: d.codigo_nube,
            nombre: d.nombre_form,
            pago: d.pago_form,
            saldo_nube: d.saldo_nube_hoy,
            saldo_form: d.saldo_form,
            tras: d.saldo_tras_si_aplica,
            delta: d.delta_saldo_tras_vs_form,
            resultado: d.resultado,
            nota: d.nota,
          })),
        muestra_ok: detalle.filter((d) => d.calza).slice(0, 5),
        excel: OUT,
      },
      null,
      2
    )
  );

  await pool.end();
  process.exit(resumen.listo_para_aplicar || (descuadres === 0 && noMatch === 0) ? 0 : 0);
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
