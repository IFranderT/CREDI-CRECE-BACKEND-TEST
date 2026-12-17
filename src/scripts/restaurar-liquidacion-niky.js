/**
 * Restaura pago de liquidación de renovación Niky (anulado por error como duplicado).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool } = require('../config/db');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');

const PAGO_ID = 'ff435994-f6a5-4baf-9add-46fcc80488d8';
const PRESTAMO_VIEJO = 'ff436176-61fa-4c32-9394-c35c64bd0b68';

(async () => {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE Pagos SET deleted_at = NULL, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
      [PAGO_ID]
    );
    await recalcularSaldoPrestamoDesdePagos(conn, PRESTAMO_VIEJO);
    await conn.commit();
    console.log('Restaurado pago liquidación Niky:', PAGO_ID);

    const audit = await runAuditoriaIntegridad();
    console.log('Calificación:', audit.calificacion);
    console.log('Problemas total:', audit.problemas_total);
    console.log('Duplicados:', audit.pagos_duplicados_dia.length);
    console.log('Multi activos:', audit.clientes_multiples_activos.length);
    if (audit.clientes_multiples_activos.length) {
      console.log(JSON.stringify(audit.clientes_multiples_activos, null, 2));
    }
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
