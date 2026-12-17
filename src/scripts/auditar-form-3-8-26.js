/**
 * Dry-run: calza pagos de 3-8-26.xlsx vs saldo actual en nube (sin aplicar).
 * node src/scripts/auditar-form-3-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const FILE = path.join(__dirname, '../../../3-8-26.xlsx');
const TOL = 1;
const DIA = '2026-08-03';

const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

async function main() {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheetName =
    wb.SheetNames.find((n) => /respuesta|formulario/i.test(n)) || wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: null, raw: true });

  const pagos = rows
    .map((r, i) => ({
      i: i + 1,
      ts: r.Timestamp,
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: Number(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: Number(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      id_form: r['ID del Cliente'],
      obs: r.Observaciones,
    }))
    .filter((p) => p.nombre || p.pago);

  const cloud = await query(`
    SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.monto_desembolsado,
           p.estado
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);

  const pagosNube = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, c.id AS codigo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [`${DIA} 00:00:00`, `${DIA.slice(0, 8)}${String(Number(DIA.slice(8, 10)) + 1).padStart(2, '0')} 00:00:00`]
  );
  // safer fin de día
  const pagosNube2 = await query(
    `SELECT pg.prestamo_id, pg.monto_pagado, c.id AS codigo, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= '2026-08-03 00:00:00' AND pg.fecha_pago < '2026-08-04 00:00:00'`
  );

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

  function matchClient(p) {
    if (p.id_form != null && p.id_form !== '') {
      const id = String(p.id_form).trim();
      const hit =
        byCodigo.get(id) ||
        byCodigo.get(String(Number(id))) ||
        byCodigo.get(`CC-${id}`) ||
        byCodigo.get(`CC-${Number(id)}`);
      if (hit) return { hit, how: 'id_form' };
    }
    const n = norm(p.nombre);
    if (byName.has(n) && byName.get(n).length === 1) {
      return { hit: byName.get(n)[0], how: 'nombre_exact' };
    }
    const cands = [];
    for (const [k, arr] of byName) {
      if (n && (k.includes(n) || n.includes(k))) cands.push(...arr);
    }
    const uniq = [...new Map(cands.map((x) => [x.prestamo_id, x])).values()];
    if (uniq.length === 1) return { hit: uniq[0], how: 'nombre_fuzzy' };
    if (uniq.length > 1) return { hit: null, how: 'ambiguo', cands: uniq.slice(0, 6) };

    const toks = n.split(' ').filter((t) => t.length > 2);
    const scored = [];
    for (const [k, arr] of byName) {
      const score = toks.filter((t) => k.includes(t)).length;
      if (score >= 2) for (const a of arr) scored.push({ a, score });
    }
    scored.sort((x, y) => y.score - x.score);
    if (
      scored.length &&
      scored[0].score >= Math.min(2, toks.length) &&
      (scored.length === 1 || scored[0].score > (scored[1]?.score || 0))
    ) {
      return { hit: scored[0].a, how: 'nombre_tokens' };
    }
    return { hit: null, how: 'no_match' };
  }

  const ok = [];
  const descuadre = [];
  const liqOk = [];
  const liqBad = [];
  const noMatch = [];
  const ambig = [];
  const codigosMal = [];
  const alreadyPaid = [];
  let sumPago = 0;
  let formEqCloud = 0;
  let matchId = 0;
  let matchNombre = 0;

  const porUsuario = {};

  for (const p of pagos) {
    sumPago += Number(p.pago) || 0;
    const u = p.usuario || '(sin usuario)';
    if (!porUsuario[u]) porUsuario[u] = { n: 0, pago: 0 };
    porUsuario[u].n += 1;
    porUsuario[u].pago += Number(p.pago) || 0;

    const m = matchClient(p);
    if (m.how === 'ambiguo') {
      ambig.push({
        i: p.i,
        nombre: p.nombre,
        pago: p.pago,
        saldo_form: p.saldo_form,
        id_form: p.id_form,
        cands: m.cands.map((c) => `${c.codigo} ${c.nombre_completo}`),
      });
      continue;
    }
    if (!m.hit) {
      noMatch.push({
        i: p.i,
        nombre: p.nombre,
        pago: p.pago,
        saldo_form: p.saldo_form,
        id_form: p.id_form,
        usuario: p.usuario,
      });
      continue;
    }

    if (m.how === 'id_form') matchId += 1;
    else matchNombre += 1;

    // ID form vs código: si id_form no coincide con el código del match (nombre)
    if (p.id_form != null && p.id_form !== '' && m.how !== 'id_form') {
      codigosMal.push({
        i: p.i,
        id_form: p.id_form,
        nombre_form: p.nombre,
        match_codigo: m.hit.codigo,
        match_nombre: m.hit.nombre_completo,
        how: m.how,
        nota: 'El ID del form no apuntó a activo; se emparejó por nombre',
      });
    }

    // Verificar que el código numérico del form (si match por id) sea coherente con el nombre
    if (m.how === 'id_form') {
      const nf = norm(p.nombre);
      const nn = norm(m.hit.nombre_completo);
      const toks = nf.split(' ').filter((t) => t.length > 2);
      const score = toks.filter((t) => nn.includes(t)).length;
      if (toks.length >= 2 && score < 1) {
        codigosMal.push({
          i: p.i,
          id_form: p.id_form,
          codigo: m.hit.codigo,
          nombre_form: p.nombre,
          nombre_nube: m.hit.nombre_completo,
          how: 'id_vs_nombre',
          nota: 'ID apunta a otro nombre (poca coincidencia de tokens)',
        });
      }
    }

    const c = m.hit;
    const saldoNube = Number(c.saldo_pendiente);
    const pago = Number(p.pago) || 0;
    const formS = Number(p.saldo_form);
    const esperado = Number((saldoNube - pago).toFixed(2));
    const delta = Number((esperado - formS).toFixed(2));

    if (Math.abs(saldoNube - formS) <= TOL) formEqCloud += 1;

    const ya = pagosNube2.filter((x) => x.prestamo_id === c.prestamo_id);
    const row = {
      i: p.i,
      nombre_form: p.nombre,
      nombre_nube: c.nombre_completo,
      codigo: c.codigo,
      how: m.how,
      usuario: p.usuario,
      pago,
      saldo_form: formS,
      saldo_nube: saldoNube,
      esperado_despues: esperado,
      delta,
      cobrador: c.cobrador_email || c.cobrador_nombre,
      id_form: p.id_form,
      pagos_nube_3ago: ya.map((x) => Number(x.monto_pagado)),
    };
    if (ya.length) alreadyPaid.push(row);

    const esLiqForm = Number.isFinite(formS) && formS <= TOL;
    if (esLiqForm) {
      if (Math.abs(saldoNube - pago) <= TOL || Math.abs(delta) <= TOL) liqOk.push(row);
      else liqBad.push({ ...row, nota: 'Form saldo 0 pero nube−pago no da ~0' });
    } else if (Math.abs(delta) <= TOL) {
      ok.push(row);
    } else {
      descuadre.push(row);
    }
  }

  for (const u of Object.keys(porUsuario)) {
    porUsuario[u].pago = Number(porUsuario[u].pago.toFixed(2));
  }

  const brief = (r) => ({
    i: r.i,
    form: r.nombre_form,
    nube: r.nombre_nube,
    codigo: r.codigo,
    id_form: r.id_form,
    match: r.how,
    usuario: r.usuario,
    cobrador_sistema: r.cobrador,
    pago: r.pago,
    saldo_nube: r.saldo_nube,
    esperado: r.esperado_despues,
    saldo_form: r.saldo_form,
    delta: r.delta,
    nota: r.nota || undefined,
  });

  const resumen = {
    archivo: `3-8-26.xlsx / ${sheetName}`,
    filas: pagos.length,
    sum_pagos_form: Number(sumPago.toFixed(2)),
    por_usuario: porUsuario,
    match_por_id: matchId,
    match_por_nombre: matchNombre,
    calzan_ok: ok.length + liqOk.length,
    abonos_parciales_ok: ok.length,
    liquidaciones_ok: liqOk.length,
    liquidaciones_descuadre: liqBad.length,
    descuadres: descuadre.length,
    no_match: noMatch.length,
    ambiguos: ambig.length,
    alertas_codigo_nombre: codigosMal.length,
    ya_pago_3ago_en_nube: alreadyPaid.length,
    n_pagos_nube_2026_08_03: pagosNube2.length,
    sum_pagos_nube_2026_08_03: Number(
      pagosNube2.reduce((s, x) => s + Number(x.monto_pagado || 0), 0).toFixed(2)
    ),
    filas_donde_saldo_form_igual_nube_hoy: formEqCloud,
    criterio:
      'sin aplicar: esperado = saldo_nube − pago_form ≈ saldo_form (±1). saldo_form≈0 → liquidación.',
    listo_para_aplicar:
      noMatch.length === 0 &&
      ambig.length === 0 &&
      descuadre.length === 0 &&
      liqBad.length === 0 &&
      pagosNube2.length === 0,
  };

  console.log(
    JSON.stringify(
      {
        resumen,
        liquidaciones_ok: liqOk.map(brief),
        liquidaciones_descuadre: liqBad.map(brief),
        descuadres: descuadre.map(brief),
        no_match: noMatch,
        ambiguos: ambig,
        alertas_codigo_nombre: codigosMal,
        abonos_ok_resumen: {
          n: ok.length,
          sum_pagos: Number(ok.reduce((s, r) => s + r.pago, 0).toFixed(2)),
        },
        Juan_Carlos_si_hay: pagos
          .filter((p) => /juan carlos/i.test(p.usuario))
          .map((p) => ({
            i: p.i,
            nombre: p.nombre,
            id: p.id_form,
            pago: p.pago,
            saldo: p.saldo_form,
            usuario: p.usuario,
          })),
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
