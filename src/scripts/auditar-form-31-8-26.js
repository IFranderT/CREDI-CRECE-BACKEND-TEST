/**
 * Auditoría en seco: 31-8-26.xlsx vs nube (pagos + renovaciones + cierres).
 *   node src/scripts/auditar-form-31-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const FILE = path.join(__dirname, '../../../31-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Auditoria_cobros_31-8-26.xlsx');
const DIA = '2026-08-31';
const TOL = 1.01;
const TASA_MENSUAL = 0.1;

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

function parseRenov(txt) {
  const s = String(txt || '').trim();
  if (!s) return null;
  if (!/monto|renov|interes|plazo/i.test(s)) return null;
  const monto = Number((s.match(/monto\s*([\d.,]+)/i) || [])[1]?.replace(/,/g, ''));
  const tasaPct = Number((s.match(/([\d.]+)\s*%/) || [])[1]);
  const plazo = Number((s.match(/plazo\s*(\d+)\s*sem/i) || s.match(/(\d+)\s*semanas/i) || [])[1]);
  const base = Number((s.match(/(\d+)\s*base/i) || [])[1]);
  const prorroga = Number((s.match(/(\d+)\s*prorroga/i) || [])[1]);
  const reciboM = s.match(/recibo\s*(\d+)/i);
  const recibo = reciboM ? String(reciboM[1]).padStart(6, '0') : null;
  return {
    raw: s,
    monto: Number.isFinite(monto) ? monto : null,
    tasa: Number.isFinite(tasaPct) ? tasaPct / 100 : null,
    plazo_total: Number.isFinite(plazo) ? plazo : null,
    plazo_base: Number.isFinite(base) ? base : Number.isFinite(plazo) ? plazo : null,
    prorroga: Number.isFinite(prorroga) ? prorroga : 0,
    recibo,
  };
}

function parseDiasFromRenov(txt) {
  const s = String(txt || '').toUpperCase();
  const dias = [];
  const map = [
    ['LUNES', /LUNES/],
    ['MARTES', /MARTES/],
    ['MIERCOLES', /MIERCOLES|MIÉRCOLES/],
    ['JUEVES', /JUEVES/],
    ['VIERNES', /VIERNES/],
    ['SABADO', /SABADO|SÁBADO/],
    ['DOMINGO', /DOMINGO/],
  ];
  for (const [d, re] of map) {
    if (re.test(s)) dias.push(d);
  }
  return dias;
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets['Respuestas de formulario 1'] || wb.Sheets[wb.SheetNames[0]];
  const form = XLSX.utils
    .sheet_to_json(sheet, { defval: null, raw: true })
    .map((r, i) => ({
      fila: i + 2,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      cobrador: esAccner(r.Usuario)
        ? 'Accner'
        : esAlvaro(r.Usuario)
          ? 'Alvaro'
          : String(r.Usuario || '?'),
      renov: parseRenov(
        r['Datos Renovacion'] ||
          r['Datos de renovacion'] ||
          r['Datos renovacion'] ||
          r['Datos renovación'] ||
          r.Observaciones
      ),
      ts: r.Timestamp,
    }))
    .filter((p) => Number.isFinite(p.id) && p.id > 0 && p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador,
           p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_desembolsado,
           p.monto_total_pagar, p.plazo_semanas, p.tasa_interes_aplicada, p.dias_de_cobro,
           p.renovacion_previa_id, p.fecha_desembolso, p.cuota_semanal_base,
           p.numero_recibo_fisico
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);
  const byCodigo = new Map();
  for (const c of cloud) {
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      byCodigo.set(String(Number(m[1])), c);
      byCodigo.set(`CC-${Number(m[1])}`, c);
    }
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosDia = await query(
    `SELECT c.id AS codigo, c.nombre_completo, pg.monto_pagado, pg.tipo_cobro,
            pg.registrado_por_admin, u.nombre_completo AS cobrador, pg.fecha_pago
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY u.nombre_completo, c.nombre_completo`,
    [inicio, fin]
  );
  const pagosMap = new Map();
  for (const p of pagosDia) {
    if (!pagosMap.has(p.codigo)) pagosMap.set(p.codigo, []);
    pagosMap.get(p.codigo).push(p);
  }

  const logsRenov = await query(
    `SELECT r.*, c.id AS codigo, p.plazo_semanas, p.tasa_interes_aplicada, p.monto_desembolsado,
            p.dias_de_cobro, p.estado, p.saldo_pendiente, p.monto_total_pagar, p.cuota_semanal_base,
            p.numero_recibo_fisico,
            (SELECT COALESCE(SUM(h.semanas_extra),0) FROM Historial_Prorrogas h
             WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS semanas_prorroga
     FROM Renovaciones_Log r
     JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE DATE(r.fecha_renovacion) = ? OR DATE(p.fecha_desembolso) = ?`,
    [DIA, DIA]
  );

  const cierres = await query(
    `SELECT cc.cobrador_id, u.nombre_completo, cc.monto_efectivo, cc.transacciones, cc.fecha_cierre
     FROM Cierre_Caja cc
     LEFT JOIN Usuarios u ON u.id = cc.cobrador_id
     WHERE cc.deleted_at IS NULL AND DATE(cc.fecha_cierre) = ?`,
    [DIA]
  );

  const detalle = [];
  const renovDetalle = [];
  const porCob = {};
  const formIds = new Set(form.map((p) => `CC-${p.id}`));

  for (const p of form) {
    if (!porCob[p.cobrador]) porCob[p.cobrador] = { n: 0, monto: 0, renov: 0 };
    porCob[p.cobrador].n += 1;
    porCob[p.cobrador].monto += p.pago;
    if (p.renov) porCob[p.cobrador].renov += 1;

    const match = byCodigo.get(`CC-${p.id}`) || byCodigo.get(String(p.id));
    const ya = match ? pagosMap.get(String(match.codigo)) || [] : [];
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado), 0));
    const salNube = match ? money(match.saldo_pendiente) : null;

    let estado;
    let calza = false;

    if (!match) {
      estado = 'NO_MATCH';
    } else if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      if (p.renov && match.renovacion_previa_id) {
        estado = 'YA_EN_NUBE_RENOV';
        calza = true;
      } else if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL) {
        estado = 'YA_EN_NUBE_CALZA';
        calza = true;
      } else if (
        p.saldo_form === 0 &&
        (match.estado === 'Pagado' || salNube <= TOL || match.renovacion_previa_id)
      ) {
        estado = 'YA_EN_NUBE_LIQ_RENOV';
        calza = true;
      } else {
        estado = 'YA_EN_NUBE_DESCUADRE';
      }
    } else if (ya.length) {
      estado = `YA_EN_NUBE_MONTO_DIFF (nube=${yaMonto})`;
    } else if (p.renov) {
      if (Math.abs(p.pago - salNube) <= TOL || p.saldo_form === 0) {
        estado = Math.abs(p.pago - salNube) <= TOL ? 'PENDIENTE_RENOV_CALZA' : 'PENDIENTE_RENOV_PAGO_DIFF';
        calza = Math.abs(p.pago - salNube) <= TOL;
      } else {
        estado = `PENDIENTE_RENOV_DESCUADRE (saldo_nube=${salNube})`;
      }
    } else {
      const post = money(Math.max(0, salNube - p.pago));
      if (p.pago > salNube + 0.01) {
        estado = `PENDIENTE_PAGO_GT_SALDO (${salNube})`;
      } else if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL) {
        estado = 'PENDIENTE_CALZA';
        calza = true;
      } else {
        estado = `PENDIENTE_DESCUADRE (post=${post})`;
      }
    }

    detalle.push({
      fila: p.fila,
      codigo: `CC-${p.id}`,
      nombre_form: p.nombre,
      nombre_nube: match?.nombre_completo || null,
      cobrador_form: p.cobrador,
      cobrador_nube: match?.cobrador || null,
      pago: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube: salNube,
      pagos_dia: yaMonto,
      renov: !!p.renov,
      estado,
      calza,
    });

    if (p.renov) {
      const log = logsRenov.find((l) => String(l.codigo) === `CC-${p.id}`);
      const plazoBase = p.renov.plazo_base || p.renov.plazo_total;
      const diasForm = parseDiasFromRenov(p.renov.raw);
      let diasNube = match?.dias_de_cobro || ['LUNES'];
      if (typeof diasNube === 'string') {
        try {
          diasNube = JSON.parse(diasNube);
        } catch {
          diasNube = [diasNube];
        }
      }
      const diasCalc = diasForm.length ? diasForm : diasNube;
      const calc =
        p.renov.monto && plazoBase
          ? calcularCuotaYDistribucion(p.renov.monto, plazoBase, diasCalc, TASA_MENSUAL)
          : null;
      const totalEsp =
        p.renov.monto != null && p.renov.tasa != null
          ? money(p.renov.monto * (1 + p.renov.tasa))
          : null;

      renovDetalle.push({
        codigo: `CC-${p.id}`,
        nombre: p.nombre,
        form_raw: p.renov.raw,
        form_monto: p.renov.monto,
        form_tasa_pct: p.renov.tasa != null ? p.renov.tasa * 100 : null,
        form_plazo: p.renov.plazo_total,
        form_base: plazoBase,
        form_prorroga: p.renov.prorroga,
        form_recibo: p.renov.recibo,
        form_dias: diasForm.length ? diasForm : null,
        pago_liq: p.pago,
        saldo_nube_antes: salNube,
        pago_eq_saldo: salNube != null && Math.abs(p.pago - salNube) <= TOL,
        calc_total: calc ? money(calc.montoTotalPagar) : null,
        calc_tasa_pct: calc ? money(calc.tasaInteresAplicada * 100) : null,
        calc_cuota: calc ? money(calc.cuotaSemanalBase) : null,
        calc_cuota_dia: calc ? money(calc.cuotaPorDiaDeCobro) : null,
        total_esp_form: totalEsp,
        calc_ok:
          calc && totalEsp != null ? Math.abs(calc.montoTotalPagar - totalEsp) <= TOL : null,
        tasa_ok:
          calc && p.renov.tasa != null
            ? Math.abs(calc.tasaInteresAplicada - p.renov.tasa) < 0.005
            : null,
        dias_nube_actual: diasNube,
        dias_cambio: diasForm.length && JSON.stringify(diasForm) !== JSON.stringify(diasNube),
        efectivo_entregar: salNube != null && p.renov.monto != null ? money(p.renov.monto - salNube) : null,
        nube_log: !!log,
        nube_desembolso: log ? money(log.nuevo_desembolso) : null,
        nube_plazo: log ? Number(log.plazo_semanas) : null,
        nube_recibo: log?.numero_recibo_fisico || match?.numero_recibo_fisico || null,
      });
    }
  }

  const soloNube = pagosDia
    .filter((p) => !formIds.has(String(p.codigo)))
    .map((p) => ({
      codigo: p.codigo,
      nombre: p.nombre_completo,
      cobrador: p.cobrador,
      monto: money(p.monto_pagado),
      tipo: p.tipo_cobro,
      admin: Number(p.registrado_por_admin) === 1,
    }));

  for (const k of Object.keys(porCob)) porCob[k].monto = money(porCob[k].monto);

  const aplicados = detalle.filter((d) => String(d.estado).startsWith('YA_EN_NUBE'));
  const pendientesCalza = detalle.filter(
    (d) => d.estado === 'PENDIENTE_CALZA' || d.estado === 'PENDIENTE_RENOV_CALZA'
  );
  const descuadres = detalle.filter((d) => !d.calza && !String(d.estado).startsWith('YA_EN_NUBE'));

  const cierrePorCob = {};
  for (const c of cierres) {
    const k = c.nombre_completo || c.cobrador_id;
    cierrePorCob[k] = {
      monto: money(c.monto_efectivo),
      transacciones: Number(c.transacciones),
    };
  }

  const recaudoNubePorCob = {};
  for (const p of pagosDia) {
    const k = p.cobrador || '?';
    if (!recaudoNubePorCob[k]) recaudoNubePorCob[k] = { n: 0, monto: 0 };
    recaudoNubePorCob[k].n += 1;
    recaudoNubePorCob[k].monto += Number(p.monto_pagado);
  }
  for (const k of Object.keys(recaudoNubePorCob)) {
    recaudoNubePorCob[k].monto = money(recaudoNubePorCob[k].monto);
  }

  const cierreCheck = Object.entries(recaudoNubePorCob).map(([cob, rec]) => {
    const cierre = Object.entries(cierrePorCob).find(([n]) => norm(n).includes(norm(cob).split(' ')[0]))?.[1]
      || cierrePorCob[cob];
    return {
      cobrador: cob,
      pagos_nube: rec.n,
      recaudo_nube: rec.monto,
      cierre_monto: cierre?.monto ?? null,
      cierre_tx: cierre?.transacciones ?? null,
      calza_cierre: cierre ? Math.abs(cierre.monto - rec.monto) <= TOL && cierre.transacciones === rec.n : null,
    };
  });

  const resumen = {
    dia: DIA,
    filas: form.length,
    monto_form: money(form.reduce((s, p) => s + p.pago, 0)),
    por_cobrador_form: porCob,
    nube_pagos_dia: pagosDia.length,
    nube_monto_dia: money(pagosDia.reduce((s, p) => s + Number(p.monto_pagado), 0)),
    recaudo_nube_por_cobrador: recaudoNubePorCob,
    ya_en_nube: aplicados.length,
    ya_en_nube_calza: aplicados.filter((d) => d.calza).length,
    pendientes_calzan: pendientesCalza.length,
    descuadres_o_otros: descuadres.length,
    solo_nube_sin_form: soloNube.length,
    renovaciones_form: renovDetalle.length,
    cierres,
    cierre_vs_recaudo: cierreCheck,
    veredicto:
      aplicados.length === form.length &&
      aplicados.every((d) => d.calza) &&
      soloNube.length === 0 &&
      cierreCheck.every((c) => c.calza_cierre !== false)
        ? 'TODO OK — form, nube, saldos y cierres calzan'
        : aplicados.length === form.length && soloNube.length === 0
          ? 'FORM APLICADO; revisar saldos o cierres'
          : pendientesCalza.length === form.length
            ? 'NADA APLICADO; todos calzan para cargar'
            : pendientesCalza.length + descuadres.length === 0
              ? 'REVISAR — sin pendientes ni descuadres claros'
              : 'MIXTO — ver detalle',
  };

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Pagos');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(renovDetalle.length ? renovDetalle : [{ info: 'sin renov' }]),
    'Renovacion'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(descuadres.length ? descuadres : [{ info: 'ninguno' }]),
    'Descuadres'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(soloNube.length ? soloNube : [{ info: 'ninguno' }]),
    'SoloNube'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(cierreCheck),
    'Cierres'
  );
  XLSX.writeFile(outWb, OUT);

  console.log(
    JSON.stringify(
      {
        resumen,
        renovaciones: renovDetalle,
        descuadres,
        solo_nube: soloNube,
        cierre_vs_recaudo: cierreCheck,
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
