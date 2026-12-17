require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const ITEMS = [
  {
    codigo: 'CC-276',
    nombre: 'Jacqueline',
    prestamo: 'acb8703c-0cf2-4aeb-9231-910d1b4434f4',
    total: 3450,
    pago: 'ba5b1f86-c90f-4fda-989a-5d51789e27fe',
  },
  {
    codigo: 'CC-273',
    nombre: 'Alioska',
    prestamo: '3ed84777-00c8-418b-8a66-84b7f8427ca0',
    total: 5750,
    pago: 'be8712ad-dced-48bf-bfd2-482f440c759f',
  },
];

const ni = (d) =>
  new Date(new Date(d).getTime() - 6 * 3600 * 1000).toISOString().slice(0, 10);

(async () => {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    for (const it of ITEMS) {
      const [rows] = await conn.execute(
        `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos WHERE id = ? LIMIT 1`,
        [it.pago]
      );
      if (!rows.length) throw new Error(`pago no encontrado ${it.pago}`);
      console.log('RESTAURAR', it.codigo, rows[0]);
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NULL, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
        [it.pago]
      );
      const saldo = await recalcularSaldoPrestamoDesdePagos(conn, it.prestamo);
      console.log('SALDO', it.codigo, saldo);
    }
    await conn.commit();

    const [cli] = await query(`SELECT cobrador_id FROM Clientes WHERE id = 'CC-276' LIMIT 1`);
    await bumpCarteraVersion(null, cli.cobrador_id);

    for (const it of ITEMS) {
      const pagos = await query(
        `SELECT fecha_pago, monto_pagado FROM Pagos
         WHERE prestamo_id = ? AND deleted_at IS NULL ORDER BY fecha_pago`,
        [it.prestamo]
      );
      let s = it.total;
      console.log('\n', it.codigo, it.nombre);
      for (const p of pagos) {
        s = Number((s - Number(p.monto_pagado)).toFixed(2));
        console.log(ni(p.fecha_pago), Number(p.monto_pagado), '→', s);
      }
    }
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
