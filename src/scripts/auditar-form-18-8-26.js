require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../18-8-26.xlsx');
const DIA = '2026-08-18';
const TOL = 1.01;
const COB1 = 'COB-mq879bqw';
const COB2 = 'COB-mq879qxc';
const TASA = 0.1;

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
const normCed = (s) => String(s || '').toUpperCase().replace(/[-\s]/g, '');

function esAlbaro(u) {
  const s = norm(u);
  return s.includes('ALVARO') || s.includes('ALBARO') || s.includes('FLORES') || s.includes('COBRADOR 2');
}
function esAccner(u) {
  const s = norm(u);
  return s.includes('ACCNER') || s.includes('TURCIOS');
}

function planPct(monto, pct, plazoPapel) {
  const semInt = Math.round((Number(pct) / 10) * 4);
  const plazo = Math.max(1, Math.floor(Number(plazoPapel) || semInt));
  const prorroga = Math.max(0, plazo - semInt);
  const total = money(monto * (1 + Number(pct) / 100));
  const calc = calcularCuotaYDistribucion(monto, semInt, ['MIERCOLES'], TASA);
  return {
    sem_interes: semInt,
    plazo_total: plazo,
    prorroga,
    total,
    cuota: money(total / semInt),
    tasa_calc: calc.tasaInteresAplicada,
  };
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  const cols = raw[0] ? Object.keys(raw[0]) : [];
  const form = raw.map((r, i) => ({
    fila: i + 1,
    id: Number(r['ID del Cliente']),
    nombre: String(r['Nombre del Cliente'] || '').trim(),
    pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
    saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
    usuario: String(r.Usuario || '').trim(),
    obs: r.Observaciones || r.observaciones || null,
    ts: r.Timestamp,
  }));
  const pagosForm = form.filter((p) => p.pago > 0);

  const keydiForm = form.filter((p) => /KEYDI|LORENA ROMERO|GALEANO/i.test(p.nombre) || p.id === 0);
  const julioForm = form.filter((p) => /JULIO|HIDALGO|AROSTEGUI/i.test(p.nombre));

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.telefono, c.cobrador_id,
           u.nombre_completo AS cobrador, p.id AS prestamo_id, p.estado,
           p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar,
           p.plazo_semanas, p.tasa_interes_aplicada, p.cuota_semanal_base,
           p.numero_recibo_fisico, p.fecha_desembolso, p.dias_de_cobro, p.periodicidad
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

  const keydiCli = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.cobrador_id, u.nombre_completo AS cobrador
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL
       AND (c.nombre_completo LIKE '%KEYDI%' OR c.nombre_completo LIKE '%LORENA ROMERO%'
            OR c.nombre_completo LIKE '%GALEANO%' OR REPLACE(REPLACE(c.cedula,'-',''),' ','') LIKE '%7673005840007%')`
  );
  const julioCli = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.telefono, c.cobrador_id
     FROM Clientes c WHERE c.deleted_at IS NULL
       AND (c.nombre_completo LIKE '%HIDALGO%' OR c.nombre_completo LIKE '%AROSTEGUI%'
            OR c.nombre_completo LIKE '%JULIO JOS%'
            OR REPLACE(REPLACE(c.cedula,'-',''),' ','') LIKE '%1612310840004%'
            OR c.telefono LIKE '%86980176%')`
  );
  const recibos = await query(
    `SELECT numero_recibo_fisico, cliente_id, estado, monto_desembolsado, saldo_pendiente
     FROM Prestamos WHERE deleted_at IS NULL
       AND numero_recibo_fisico IN ('002000','002001','001998','001999','102000')`
  );

  let keydiActivo = null;
  if (keydiCli.length) {
    const pres = await query(
      `SELECT p.*, c.nombre_completo FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.cliente_id = ? AND p.deleted_at IS NULL ORDER BY p.fecha_desembolso DESC`,
      [keydiCli[0].id]
    );
    const pagos = await query(
      `SELECT DATE_FORMAT(CONVERT_TZ(g.fecha_pago,'+00:00','-06:00'), '%Y-%m-%d') AS dia,
              g.monto_pagado
       FROM Pagos g JOIN Prestamos p ON p.id = g.prestamo_id
       WHERE p.cliente_id = ? AND g.deleted_at IS NULL AND p.deleted_at IS NULL
       ORDER BY g.fecha_pago`,
      [keydiCli[0].id]
    );
    keydiActivo = { cliente: keydiCli[0], prestamos: pres, pagos };
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosDia = await query(
    `SELECT pg.monto_pagado, c.id AS codigo, c.nombre_completo, pg.cobrador_id,
            u.nombre_completo AS cobrador, p.estado, p.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY c.nombre_completo`,
    [inicio, fin]
  );

  const detalle = [];
  for (const p of pagosForm) {
    const match = Number.isFinite(p.id) ? resolve(p.id) : null;
    const cobradorForm = esAccner(p.usuario) ? 'Accner' : esAlbaro(p.usuario) ? 'Albaro' : p.usuario;
    if (!match) {
      detalle.push({
        fila: p.fila,
        codigo: Number.isFinite(p.id) ? `CC-${p.id}` : null,
        nombre_form: p.nombre,
        cobrador_form: cobradorForm,
        pago: p.pago,
        saldo_form: p.saldo_form,
        resultado: 'NO_MATCH',
        calza: false,
      });
      continue;
    }
    const salNube = money(match.saldo_pendiente);
    const post = money(Math.max(0, salNube - p.pago));
    const ya = pagosDia.filter((x) => String(x.codigo) === String(match.codigo));
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    let calza = false;
    let resultado;
    if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
    } else if (ya.length) {
      resultado = 'YA_EN_NUBE_MONTO_DIFF';
    } else {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
      resultado = calza ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
    }
    detalle.push({
      fila: p.fila,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      cobrador_form: cobradorForm,
      cobrador_nube: match.cobrador,
      cobrador_id: match.cobrador_id,
      estado: match.estado,
      pago: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube: salNube,
      post_teorico: post,
      pago_nube_dia: yaMonto,
      diff_saldo: money((p.saldo_form || 0) - post),
      resultado,
      calza,
    });
  }

  const keydiPlan = planPct(4000, 15, 7);
  const julioPlan = planPct(15000, 20, 8);

  const c1 = detalle.filter((d) => d.cobrador_form === 'Accner');
  const c2 = detalle.filter((d) => d.cobrador_form === 'Albaro');
  const otros = detalle.filter((d) => d.cobrador_form !== 'Accner' && d.cobrador_form !== 'Albaro');
  const pack = (arr) => ({
    n: arr.length,
    monto: money(arr.reduce((s, x) => s + x.pago, 0)),
    calzan: arr.filter((x) => x.calza).length,
    no: arr.filter((x) => !x.calza),
  });

  const seq = await query(`SELECT valor FROM Parametros_Globales WHERE clave = 'SEC_CLIENTE'`);

  console.log(
    JSON.stringify(
      {
        archivo: FILE,
        columnas: cols,
        filas_form: form.length,
        pagos: pagosForm.length,
        usuarios: [...new Set(pagosForm.map((p) => p.usuario))],
        resumen: { accner: pack(c1), albaro: pack(c2), otros: pack(otros) },
        keydi_form: keydiForm,
        julio_form: julioForm,
        keydi_nube: keydiActivo,
        julio_nube: julioCli,
        recibos,
        seq,
        renov_keydi: {
          recibo: '002000',
          desembolso: 4000,
          pct: 15,
          ...keydiPlan,
          nota: 'renovación con saldo: efectivo = 4000 - saldo_viejo; nuevo total 4600; plazo 6+1',
        },
        nuevo_julio: {
          recibo: '002001',
          codigo_siguiente: `CC-${Number(seq[0]?.valor || 0) + 1}`,
          desembolso: 15000,
          pct: 20,
          ...julioPlan,
          dias: ['MIERCOLES'],
          cobrador: 'Cobrador 1 / Vielka',
          total: 18000,
          cuota: 2250,
        },
        detalle,
        pagos_ya_nube_18: pagosDia,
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
