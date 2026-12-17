/**
 * Dry-run: calza pagos de 1-8-26.xlsx vs saldo actual en nube (sin aplicar).
 * node src/scripts/auditar-form-1-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const FILE = path.join(__dirname, '../../../1-8-26.xlsx');
const TOL = 1; // C$

const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

async function main() {
  const rows = XLSX.utils.sheet_to_json(
    XLSX.readFile(FILE, { raw: true, cellDates: true }).Sheets['Respuestas de formulario 1'],
    { defval: null, raw: true }
  );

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
           p.estado, p.fecha_desembolso, p.plazo_semanas
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);

  const pagosNube = await query(`
    SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, c.id AS codigo, c.nombre_completo
    FROM Pagos pg
    JOIN Prestamos p ON p.id = pg.prestamo_id
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE pg.deleted_at IS NULL
      AND pg.fecha_pago >= '2026-08-01 00:00:00' AND pg.fecha_pago < '2026-08-02 00:00:00'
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
  const alreadyPaid = [];
  let sumPago = 0;

  // Also test "payments already applied" theory: form saldo ≈ cloud now
  let formEqCloud = 0;

  for (const p of pagos) {
    sumPago += Number(p.pago) || 0;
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

    const c = m.hit;
    const saldoNube = Number(c.saldo_pendiente);
    const pago = Number(p.pago) || 0;
    const formS = Number(p.saldo_form);
    const esperado = Number((saldoNube - pago).toFixed(2));
    const delta = Number((esperado - formS).toFixed(2));

    if (Math.abs(saldoNube - formS) <= TOL) formEqCloud += 1;

    const ya = pagosNube.filter((x) => x.prestamo_id === c.prestamo_id);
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
      total: Number(c.monto_total_pagar),
      pagos_nube_1ago: ya.map((x) => Number(x.monto_pagado)),
    };
    if (ya.length) alreadyPaid.push(row);

    const esLiqForm = Number.isFinite(formS) && formS <= TOL;
    if (esLiqForm) {
      // Liquidación: tras pago, form dice 0 → nube debe ≈ saldo nube
      if (Math.abs(saldoNube - pago) <= TOL || Math.abs(delta) <= TOL) {
        liqOk.push(row);
      } else {
        liqBad.push({ ...row, nota: 'Form saldo 0 pero nube−pago no da ~0' });
      }
    } else if (Math.abs(delta) <= TOL) {
      ok.push(row);
    } else {
      descuadre.push(row);
    }
  }

  // Agregados por usuario form
  const porUsuario = {};
  for (const p of pagos) {
    const u = p.usuario || '(sin usuario)';
    if (!porUsuario[u]) porUsuario[u] = { n: 0, pago: 0 };
    porUsuario[u].n += 1;
    porUsuario[u].pago += Number(p.pago) || 0;
  }
  for (const u of Object.keys(porUsuario)) {
    porUsuario[u].pago = Number(porUsuario[u].pago.toFixed(2));
  }

  const resumen = {
    archivo: '1-8-26.xlsx / Respuestas de formulario 1',
    filas: pagos.length,
    sum_pagos_form: Number(sumPago.toFixed(2)),
    por_usuario: porUsuario,
    calzan_ok: ok.length + liqOk.length,
    abonos_parciales_ok: ok.length,
    liquidaciones_ok: liqOk.length,
    liquidaciones_descuadre: liqBad.length,
    descuadres: descuadre.length,
    no_match: noMatch.length,
    ambiguos: ambig.length,
    ya_pago_1ago_en_nube_coinciden: alreadyPaid.length,
    n_pagos_nube_2026_08_01: pagosNube.length,
    sum_pagos_nube_2026_08_01: Number(
      pagosNube.reduce((s, x) => s + Number(x.monto_pagado || 0), 0).toFixed(2)
    ),
    filas_donde_saldo_form_igual_nube_hoy: formEqCloud,
    criterio:
      'sin aplicar: esperado = saldo_nube − pago_form ≈ saldo_form (±1). Si saldo_form≈0 → liquidación (pago≈saldo_nube).',
    listo_para_aplicar:
      noMatch.length === 0 &&
      ambig.length === 0 &&
      descuadre.length === 0 &&
      liqBad.length === 0 &&
      pagosNube.length === 0,
  };

  const out = {
    resumen,
    liquidaciones_ok: liqOk.map(brief),
    liquidaciones_descuadre: liqBad.map(brief),
    descuadres: descuadre.map(brief),
    no_match: noMatch,
    ambiguos: ambig,
    abonos_ok_resumen: {
      n: ok.length,
      sum_pagos: Number(ok.reduce((s, r) => s + r.pago, 0).toFixed(2)),
    },
  };

  console.log(JSON.stringify(out, null, 2));
  await pool.end();
}

function brief(r) {
  return {
    i: r.i,
    form: r.nombre_form,
    nube: r.nombre_nube,
    codigo: r.codigo,
    match: r.how,
    usuario: r.usuario,
    pago: r.pago,
    saldo_nube: r.saldo_nube,
    esperado: r.esperado_despues,
    saldo_form: r.saldo_form,
    delta: r.delta,
    nota: r.nota || undefined,
    pagos_nube_1ago: r.pagos_nube_1ago?.length ? r.pagos_nube_1ago : undefined,
  };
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
