/**
 * CC-104 Sayda — alinear monto_total del préstamo viejo (Pagado) con suma de pagos.
 * Causa: total quedó en 9150; pagos de liquidación/renovación = 8750 (7000+25%).
 *
 *   CONFIRM_CC104_TOTAL=yes node src/scripts/corregir-sayda-cc104-total-viejo.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const PRESTAMO_VIEJO = '0d988896-2ae7-45e1-a408-18bc6e40bf56';
const TOTAL_CORRECTO = 8750; // 7000 * 1.25 = suma pagos

(async () => {
  const [antes] = await query(
    `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
            p.tasa_interes_aplicada, c.cobrador_id, c.nombre_completo,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
             WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS total_pagos
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ?`,
    [PRESTAMO_VIEJO]
  );

  const preview = {
    cliente: antes.nombre_completo,
    estado: antes.estado,
    total_antes: Number(antes.monto_total_pagar),
    total_pagos: Number(antes.total_pagos),
    total_despues: TOTAL_CORRECTO,
    saldo: Number(antes.saldo_pendiente),
    hueco_antes: Number((Number(antes.monto_total_pagar) - Number(antes.total_pagos)).toFixed(2)),
  };
  console.log(JSON.stringify(preview, null, 2));

  if (process.env.CONFIRM_CC104_TOTAL !== 'yes') {
    console.log('Dry-run. Ejecute con CONFIRM_CC104_TOTAL=yes para aplicar.');
    await pool.end();
    return;
  }

  if (antes.estado !== 'Pagado') {
    throw new Error(`Se esperaba Pagado, está ${antes.estado}`);
  }
  if (Math.abs(Number(antes.total_pagos) - TOTAL_CORRECTO) > 0.02) {
    throw new Error(`Suma pagos ${antes.total_pagos} ≠ ${TOTAL_CORRECTO}; abortar.`);
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE Prestamos SET
         monto_total_pagar = ?,
         saldo_pendiente = 0,
         estado = 'Pagado',
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [TOTAL_CORRECTO, PRESTAMO_VIEJO]
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion(null, antes.cobrador_id ? [antes.cobrador_id] : null);
  const [despues] = await query(
    `SELECT estado, monto_total_pagar, saldo_pendiente,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
             WHERE pg.prestamo_id = Prestamos.id AND pg.deleted_at IS NULL) AS total_pagos
     FROM Prestamos WHERE id = ?`,
    [PRESTAMO_VIEJO]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        despues: {
          estado: despues.estado,
          total: Number(despues.monto_total_pagar),
          saldo: Number(despues.saldo_pendiente),
          total_pagos: Number(despues.total_pagos),
          diff: Number((Number(despues.monto_total_pagar) - Number(despues.total_pagos)).toFixed(2)),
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
