/**
 * CC-41 Lilliam — el 19-sep se marcó liquidación por error; debió ser cobro C$500.
 * Restaura total 5400, ajusta el pago a 500, saldo 100, estado Activo.
 *
 *   CONFIRM_CC41_FIX=yes node src/scripts/corregir-cc41-pago-no-liquidacion.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const PRESTAMO_ID = '42e45fcc-8d5e-471c-b65b-8ffd46089d0f';
const TOTAL_CORRECTO = 5400;
const PAGO_CORRECTO = 500;

(async () => {
  const [p] = await query(
    `SELECT p.*, c.cobrador_id, c.nombre_completo
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ?`,
    [PRESTAMO_ID]
  );
  const pagos = await query(
    `SELECT id, monto_pagado, fecha_pago, tipo_cobro
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_pago ASC, id ASC`,
    [PRESTAMO_ID]
  );
  const ultimo = pagos[pagos.length - 1];
  const sumaAntes = pagos
    .slice(0, -1)
    .reduce((s, x) => s + Number(x.monto_pagado), 0);
  const sumaNueva = Number((sumaAntes + PAGO_CORRECTO).toFixed(2));
  const saldoNuevo = Number((TOTAL_CORRECTO - sumaNueva).toFixed(2));

  const preview = {
    cliente: p.nombre_completo,
    estado_antes: p.estado,
    total_antes: Number(p.monto_total_pagar),
    saldo_antes: Number(p.saldo_pendiente),
    ultimo_pago: {
      id: ultimo?.id,
      monto: Number(ultimo?.monto_pagado),
      tipo: ultimo?.tipo_cobro,
      fecha: ultimo?.fecha_pago,
    },
    despues: {
      total: TOTAL_CORRECTO,
      pago_ultimo: PAGO_CORRECTO,
      suma_pagos: sumaNueva,
      saldo: saldoNuevo,
      estado: saldoNuevo > 0.01 ? 'Activo' : 'Pagado',
    },
  };
  console.log(JSON.stringify(preview, null, 2));

  if (process.env.CONFIRM_CC41_FIX !== 'yes') {
    console.log('Dry-run. Ejecute con CONFIRM_CC41_FIX=yes para aplicar.');
    await pool.end();
    return;
  }

  if (!ultimo || Math.abs(Number(ultimo.monto_pagado) - 500.1) > 0.02) {
    throw new Error('No se encontró el pago 500.10 esperado como último.');
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE Pagos SET monto_pagado = ?, tipo_cobro = 'abono', is_synced = 1, updated_at = NOW()
       WHERE id = ?`,
      [PAGO_CORRECTO, ultimo.id]
    );
    await conn.execute(
      `UPDATE Prestamos SET
         monto_total_pagar = ?,
         saldo_pendiente = ?,
         estado = 'Activo',
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [TOTAL_CORRECTO, saldoNuevo, PRESTAMO_ID]
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion(null, p.cobrador_id ? [p.cobrador_id] : null);
  const [despues] = await query(
    `SELECT estado, monto_total_pagar, saldo_pendiente,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
             WHERE pg.prestamo_id = Prestamos.id AND pg.deleted_at IS NULL) AS total_pagos
     FROM Prestamos WHERE id = ?`,
    [PRESTAMO_ID]
  );
  console.log(
    JSON.stringify(
      {
        ok: true,
        despues: {
          estado: despues.estado,
          total: Number(despues.monto_total_pagar),
          saldo: Number(despues.saldo_pendiente),
          suma_pagos: Number(despues.total_pagos),
        },
        version,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
