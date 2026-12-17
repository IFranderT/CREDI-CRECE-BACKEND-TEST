/**
 * Auditoría: 20-8-26.xlsx (pagos + renovaciones) vs TiDB.
 *   node src/scripts/auditar-form-20-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../20-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Auditoria_cobros_20-8-26.xlsx');
const DIA = '2026-08-20';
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

/** "Renovo 30000 a 12 semanas(10 base 2 prorroga) 25% pagos viernes" */
function parseRenov(txt) {
  const s = String(txt || '').trim();
  if (!s || !/renov/i.test(s)) return null;
  const monto = Number((s.match(/renov[oa]\s*([\d.,]+)/i) || [])[1]?.replace(/,/g, ''));
  const plazoTotal = Number((s.match(/a\s+(\d+)\s*sem/i) || [])[1]);
  const base = Number((s.match(/\((\d+)\s*base/i) || [])[1]);
  const prorroga = Number((s.match(/(\d+)\s*prorroga/i) || [])[1]);
  const tasaPct = Number((s.match(/([\d.]+)\s*%/) || [])[1]);
  const dia = ((s.match(/pagos?\s+(\w+)/i) || [])[1] || '').toUpperCase();
  return {
    raw: s,
    monto: Number.isFinite(monto) ? monto : null,
    plazo_total: Number.isFinite(plazoTotal) ? plazoTotal : null,
    plazo_base: Number.isFinite(base) ? base : null,
    prorroga: Number.isFinite(prorroga) ? prorroga : 0,
    tasa: Number.isFinite(tasaPct) ? tasaPct / 100 : null,
    dia_cobro: dia || null,
  };
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  const form = raw.map((r, i) => ({
    fila: i + 2,
    id: Number(r['ID del Cliente']),
    nombre: String(r['Nombre del Cliente'] || '').trim(),
    pago: money(r['Pago:'] ?? r['Pago: '] ?? 0),
    saldo_form: money(r['Saldo:'] ?? r['Saldo: '] ?? NaN),
    usuario: String(r.Usuario || '').trim(),
    renov_txt: r['Datos de renovacion'] || r['Datos de renovación'] || null,
    renov: parseRenov(r['Datos de renovacion'] || r['Datos de renovación']),
    ts: r.Timestamp,
  }));

  const cobradores = await query(
    `SELECT u.id, u.nombre_completo, u.email FROM Usuarios u
     JOIN Roles r ON r.id = u.rol_id WHERE r.nombre = 'COBRADOR'`
  );
  const c1 = cobradores.find((c) => /accner|vielka|cobrador.?1/i.test(c.nombre_completo + (c.email || '')));
  const c2 = cobradores.find((c) => /alvaro|albaro|flores|cobrador.?2/i.test(c.nombre_completo + (c.email || '')));

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.cobrador_id,
           u.nombre_completo AS cobrador, p.id AS prestamo_id, p.estado,
           p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar,
           p.plazo_semanas, p.tasa_interes_aplicada, p.cuota_semanal_base,
           p.dias_de_cobro, p.fecha_desembolso, p.renovacion_previa_id
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
  `);
  const byCodigo = new Map();
  for (const c of cloud) {
    const keys = [String(c.codigo).toUpperCase()];
    const m = String(c.codigo).match(/(\d+)/);
    if (m) keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    for (const k of keys) {
      const prev = byCodigo.get(k);
      if (!prev || (prev.estado !== 'Activo' && c.estado === 'Activo')) byCodigo.set(k, c);
    }
  }
  const resolve = (id) =>
    byCodigo.get(`CC-${Number(id)}`) || byCodigo.get(String(Number(id))) || null;

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosDia = await query(
    `SELECT pg.id, pg.monto_pagado, pg.tipo_cobro, pg.registrado_por_admin,
            pg.cobrador_id, pg.operador_id, pg.fecha_pago,
            c.id AS codigo, c.nombre_completo,
            u.nombre_completo AS cobrador_pago,
            p.estado, p.saldo_pendiente, p.id AS prestamo_id
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin]
  );

  const logsRenov = await query(
    `SELECT r.*, c.id AS codigo, c.nombre_completo,
            p.plazo_semanas, p.tasa_interes_aplicada, p.monto_desembolsado,
            p.dias_de_cobro, p.estado, p.fecha_desembolso,
            (SELECT COALESCE(SUM(h.semanas_extra),0) FROM Historial_Prorrogas h
             WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS semanas_prorroga
     FROM Renovaciones_Log r
     JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE r.fecha_renovacion >= ? AND r.fecha_renovacion < ?
        OR (p.fecha_desembolso >= ? AND p.fecha_desembolso < ? AND p.renovacion_previa_id IS NOT NULL)`,
    [inicio, fin, inicio, fin]
  ).catch(async () => {
    // fallback si fecha_desembolso es DATE
    return query(
      `SELECT r.*, c.id AS codigo, c.nombre_completo,
              p.plazo_semanas, p.tasa_interes_aplicada, p.monto_desembolsado,
              p.dias_de_cobro, p.estado, p.fecha_desembolso,
              (SELECT COALESCE(SUM(h.semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS semanas_prorroga
       FROM Renovaciones_Log r
       JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
       JOIN Clientes c ON c.id = p.cliente_id
       WHERE DATE(r.fecha_renovacion) = ? OR DATE(p.fecha_desembolso) = ?`,
      [DIA, DIA]
    );
  });

  const cierres = await query(
    `SELECT cc.*, u.nombre_completo
     FROM Cierre_Caja cc
     LEFT JOIN Usuarios u ON u.id = cc.cobrador_id
     WHERE cc.fecha_cierre >= ? AND cc.fecha_cierre < ?
        OR DATE(cc.fecha_cierre) = ?`,
    [inicio, fin, DIA]
  ).catch(() =>
    query(
      `SELECT cc.*, u.nombre_completo FROM Cierre_Caja cc
       LEFT JOIN Usuarios u ON u.id = cc.cobrador_id
       WHERE DATE(cc.fecha_cierre) = ?`,
      [DIA]
    )
  );

  const detalle = [];
  const renovDetalle = [];

  for (const p of form) {
    const match = Number.isFinite(p.id) ? resolve(p.id) : null;
    const cobradorForm = esAccner(p.usuario)
      ? 'Accner/C1'
      : esAlvaro(p.usuario)
        ? 'Alvaro/C2'
        : p.usuario || '?';

    const ya = match
      ? pagosDia.filter((x) => String(x.codigo) === String(match.codigo))
      : [];
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    const tipos = [...new Set(ya.map((x) => x.tipo_cobro || 'abono'))].join(',');

    let calza = false;
    let resultado;
    let salNube = match ? money(match.saldo_pendiente) : null;

    if (!match) {
      resultado = 'NO_MATCH';
    } else if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      // pago ya aplicado: saldo form debe ≈ saldo nube actual (post-pago)
      // si renovó, saldo nube es del crédito NUEVO (no 0 del liquidado)
      if (p.renov && match.estado === 'Activo' && match.renovacion_previa_id) {
        calza = true;
        resultado = 'YA_EN_NUBE_RENOV';
      } else if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL) {
        calza = true;
        resultado = 'YA_EN_NUBE_CALZA';
      } else if (p.saldo_form === 0 && (match.estado === 'Pagado' || salNube <= TOL)) {
        calza = true;
        resultado = 'YA_EN_NUBE_LIQUIDADO';
      } else {
        resultado = 'YA_EN_NUBE_DESCUADRE';
      }
    } else if (ya.length) {
      resultado = `YA_EN_NUBE_MONTO_DIFF (nube=${yaMonto})`;
    } else {
      // aún no aplicado
      const post = money(Math.max(0, salNube - p.pago));
      if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL) {
        resultado = 'PENDIENTE_CALZA';
      } else {
        resultado = 'PENDIENTE_DESCUADRE';
      }
    }

    detalle.push({
      fila: p.fila,
      codigo: Number.isFinite(p.id) ? `CC-${p.id}` : null,
      nombre_form: p.nombre,
      nombre_nube: match?.nombre_completo || null,
      cobrador_form: cobradorForm,
      cobrador_nube: match?.cobrador || null,
      pago_form: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube: salNube,
      estado_nube: match?.estado || null,
      pagos_dia_nube: yaMonto,
      tipo_cobro: tipos || null,
      tiene_renov_form: !!p.renov,
      resultado,
      calza: !!calza || resultado === 'YA_EN_NUBE_RENOV' || resultado === 'YA_EN_NUBE_LIQUIDADO',
      ts: p.ts ? String(p.ts) : null,
    });

    if (p.renov) {
      const log =
        logsRenov.find((l) => String(l.codigo) === String(match?.codigo)) ||
        logsRenov.find((l) => String(l.codigo) === `CC-${p.id}`);
      const activo = match?.estado === 'Activo' ? match : null;
      const montoOk =
        log && p.renov.monto != null
          ? Math.abs(money(log.nuevo_desembolso || log.monto_desembolsado) - p.renov.monto) <= TOL
          : activo && p.renov.monto != null
            ? Math.abs(money(activo.monto_desembolsado) - p.renov.monto) <= TOL
            : false;
      const plazoEsperado =
        p.renov.plazo_total != null
          ? p.renov.plazo_total
          : (p.renov.plazo_base || 0) + (p.renov.prorroga || 0);
      const plazoNube = Number(activo?.plazo_semanas ?? log?.plazo_semanas);
      const prorrogaNube = Number(activo ? (await query(
        `SELECT COALESCE(SUM(semanas_extra),0) AS n FROM Historial_Prorrogas
         WHERE prestamo_id = ? AND deleted_at IS NULL`,
        [activo.prestamo_id]
      ).then((r) => r[0]?.n).catch(() => log?.semanas_prorroga)) : log?.semanas_prorroga) || 0;
      const tasaOk =
        p.renov.tasa != null && activo
          ? Math.abs(Number(activo.tasa_interes_aplicada) - p.renov.tasa) < 0.005
          : null;
      const diaNube = String(activo?.dias_de_cobro || '')
        .toUpperCase()
        .replace(/[\[\]"]/g, '');
      const diaOk = p.renov.dia_cobro
        ? diaNube.includes(p.renov.dia_cobro.slice(0, 3)) ||
          diaNube.includes(p.renov.dia_cobro)
        : null;
      const efectivoOk =
        log &&
        Math.abs(
          money(log.efectivo_entregar) -
            money(Number(log.nuevo_desembolso) - Number(log.saldo_pendiente_anterior))
        ) <= TOL;

      renovDetalle.push({
        codigo: `CC-${p.id}`,
        nombre: p.nombre,
        form_raw: p.renov.raw,
        form_monto: p.renov.monto,
        form_plazo: plazoEsperado,
        form_base: p.renov.plazo_base,
        form_prorroga: p.renov.prorroga,
        form_tasa_pct: p.renov.tasa != null ? p.renov.tasa * 100 : null,
        form_dia: p.renov.dia_cobro,
        pago_saldo_form: p.pago,
        nube_log: !!log,
        nube_desembolso: log ? money(log.nuevo_desembolso) : activo ? money(activo.monto_desembolsado) : null,
        nube_plazo: plazoNube || null,
        nube_prorroga: prorrogaNube,
        nube_tasa_pct: activo ? Number(activo.tasa_interes_aplicada) * 100 : null,
        nube_dia: activo?.dias_de_cobro || null,
        nube_efectivo: log ? money(log.efectivo_entregar) : null,
        nube_saldo_ant: log ? money(log.saldo_pendiente_anterior) : null,
        monto_ok: montoOk,
        plazo_ok: plazoEsperado && plazoNube ? plazoEsperado === plazoNube : false,
        prorroga_ok: (p.renov.prorroga || 0) === Number(prorrogaNube || 0),
        tasa_ok: tasaOk,
        dia_ok: diaOk,
        efectivo_ok: !!efectivoOk,
        ok:
          !!log &&
          montoOk &&
          plazoEsperado === plazoNube &&
          (p.renov.prorroga || 0) === Number(prorrogaNube || 0),
      });
    }
  }

  // Pagos en nube del día que NO están en el form
  const codigosForm = new Set(
    form.filter((f) => Number.isFinite(f.id)).map((f) => `CC-${f.id}`)
  );
  const extrasNube = pagosDia
    .filter((p) => !codigosForm.has(String(p.codigo)))
    .map((p) => ({
      codigo: p.codigo,
      nombre: p.nombre_completo,
      monto: money(p.monto_pagado),
      tipo: p.tipo_cobro,
      cobrador: p.cobrador_pago,
    }));

  const porUsuario = {};
  for (const p of form) {
    const k = esAccner(p.usuario) ? 'Accner' : esAlvaro(p.usuario) ? 'Alvaro' : p.usuario || '?';
    if (!porUsuario[k]) porUsuario[k] = { filas: 0, monto: 0, renov: 0 };
    porUsuario[k].filas += 1;
    porUsuario[k].monto += p.pago;
    if (p.renov) porUsuario[k].renov += 1;
  }

  const pagosC1 = pagosDia.filter((p) => p.cobrador_id === c1?.id || /accner|vielka/i.test(p.cobrador_pago || ''));
  const pagosC2 = pagosDia.filter((p) => p.cobrador_id === c2?.id || /alvaro|albaro/i.test(p.cobrador_pago || ''));

  const resumen = {
    dia: DIA,
    filas_form: form.length,
    monto_form: money(form.reduce((s, p) => s + p.pago, 0)),
    renovaciones_form: form.filter((p) => p.renov).length,
    ya_en_nube: detalle.filter((d) => String(d.resultado).startsWith('YA_EN_NUBE')).length,
    pendientes: detalle.filter((d) => String(d.resultado).startsWith('PENDIENTE')).length,
    descuadres: detalle.filter((d) => /DESCUADRE|DIFF|NO_MATCH/.test(d.resultado)).length,
    renov_ok: renovDetalle.filter((r) => r.ok).length,
    renov_total: renovDetalle.length,
    extras_nube: extrasNube.length,
    cobrador1: c1?.nombre_completo || null,
    cobrador2: c2?.nombre_completo || null,
    pagos_nube_c1: pagosC1.length,
    monto_nube_c1: money(pagosC1.reduce((s, p) => s + Number(p.monto_pagado), 0)),
    pagos_nube_c2: pagosC2.length,
    monto_nube_c2: money(pagosC2.reduce((s, p) => s + Number(p.monto_pagado), 0)),
    pagos_nube_total: pagosDia.length,
    monto_nube_total: money(pagosDia.reduce((s, p) => s + Number(p.monto_pagado), 0)),
    cierres: cierres.map((c) => ({
      cobrador: c.nombre_completo,
      cobrador_id: c.cobrador_id,
      monto: c.monto_total ?? c.total_recaudado ?? c.monto_recaudado,
      fecha: c.fecha_cierre,
    })),
    por_usuario_form: porUsuario,
  };

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Pagos');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(renovDetalle.length ? renovDetalle : [{ info: 'Sin renovaciones en form' }]),
    'Renovaciones'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(
      extrasNube.length ? extrasNube : [{ info: 'Sin pagos extra en nube' }]
    ),
    'Extras_nube'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(
      pagosDia.map((p) => ({
        codigo: p.codigo,
        nombre: p.nombre_completo,
        monto: money(p.monto_pagado),
        tipo: p.tipo_cobro,
        cobrador: p.cobrador_pago,
        admin: p.registrado_por_admin,
        fecha: String(p.fecha_pago),
      }))
    ),
    'Pagos_nube_dia'
  );
  XLSX.writeFile(outWb, OUT);

  console.log(JSON.stringify({ resumen, renovDetalle, alvaro_form: porUsuario.Alvaro || null, alvaro_nube: { n: pagosC2.length, monto: resumen.monto_nube_c2 }, descuadres: detalle.filter((d) => !d.calza && !String(d.resultado).startsWith('YA_EN_NUBE')), pendientes: detalle.filter((d) => String(d.resultado).startsWith('PENDIENTE')) }, null, 2));
  console.log('\nExcel:', OUT);
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
