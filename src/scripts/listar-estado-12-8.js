require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const money = (n) => Number(Number(n || 0).toFixed(2));
const FILE = path.join(__dirname, '../../../12-8-26.xlsx');
const IDS_RENOV = new Set([197, 216]);

(async () => {
  const wb = XLSX.readFile(FILE);
  const rows = XLSX.utils
    .sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true })
    .map((r) => ({
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? 0),
      saldo: money(r['Saldo: '] ?? NaN),
      usuario: String(r.Usuario || ''),
    }))
    .filter((p) => p.pago > 0);

  const { inicio, fin } = rangoDiaLocal('2026-08-12');
  const pagos = await query(
    `SELECT c.id AS codigo, c.nombre_completo, pg.monto_pagado, p.saldo_pendiente, p.estado
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );
  const byCode = new Map();
  for (const p of pagos) {
    const n = String(p.codigo).match(/(\d+)/);
    if (n) byCode.set(String(Number(n[1])), p);
  }

  const ya = [];
  const pend = [];
  const renov = [];
  for (const f of rows) {
    if (IDS_RENOV.has(f.id)) {
      renov.push(f);
      continue;
    }
    const n = byCode.get(String(f.id));
    if (n && Math.abs(money(n.monto_pagado) - f.pago) <= 1) {
      ya.push({ ...f, salNube: money(n.saldo_pendiente) });
    } else {
      // saldo actual
      const act = await query(
        `SELECT saldo_pendiente, estado FROM Prestamos
         WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
        [`CC-${f.id}`]
      );
      pend.push({
        ...f,
        salNube: act[0] ? money(act[0].saldo_pendiente) : null,
        postEsp: act[0] ? money(Math.max(0, money(act[0].saldo_pendiente) - f.pago)) : null,
      });
    }
  }

  console.log('YA APLICADOS', ya.length, 'sum', money(ya.reduce((s, x) => s + x.pago, 0)));
  for (const x of ya) {
    const diff = Number.isFinite(x.saldo) ? money(x.saldo - x.salNube) : null;
    console.log(
      (Math.abs(diff || 0) <= 1 ? ' OK' : ' !!'),
      `CC-${x.id}`,
      x.nombre,
      x.pago,
      'salForm',
      x.saldo,
      'salNube',
      x.salNube,
      diff && Math.abs(diff) > 1 ? `DIFF ${diff}` : 'CALZA'
    );
  }

  console.log('\nPENDIENTES', pend.length, 'sum', money(pend.reduce((s, x) => s + x.pago, 0)));
  for (const x of pend) {
    const calza =
      Number.isFinite(x.saldo) && x.postEsp != null && Math.abs(x.saldo - x.postEsp) <= 1;
    console.log(
      calza ? ' ok' : ' !!',
      `CC-${x.id}`,
      x.nombre,
      x.pago,
      'salForm',
      x.saldo,
      'salNubeHoy',
      x.salNube,
      'postEsp',
      x.postEsp,
      calza ? 'CALZA' : 'DESCUADRE',
      x.usuario
    );
  }

  console.log('\nRENOV FORM (liq)');
  for (const x of renov) {
    const act = await query(
      `SELECT saldo_pendiente, monto_desembolsado, monto_total_pagar, plazo_semanas, estado
       FROM Prestamos WHERE cliente_id=? AND deleted_at IS NULL AND estado='Activo' LIMIT 1`,
      [`CC-${x.id}`]
    );
    const a = act[0];
    console.log(
      `CC-${x.id}`,
      x.nombre,
      'liqForm',
      x.pago,
      'salNube',
      a ? money(a.saldo_pendiente) : null,
      Math.abs((a ? money(a.saldo_pendiente) : 0) - x.pago) <= 1 ? 'LIQ_OK' : 'LIQ_DIFF',
      a
    );
  }

  const sayda = await query(
    `SELECT pg.fecha_pago, pg.monto_pagado, p.saldo_pendiente
     FROM Pagos pg JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE p.cliente_id='CC-104' AND pg.deleted_at IS NULL
     ORDER BY pg.fecha_pago DESC LIMIT 6`
  );
  console.log('\nSAYDA CC-104 últimos pagos', sayda);

  await pool.end?.();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
