/**
 * Anula pagos duplicados de carga masiva (mismo monto, mismo día local, hora 12:00 UTC)
 * conservando el cobro real de la app.
 *
 * Uso: DRY_RUN=1 node src/scripts/corregir-pagos-duplicados-carga.js
 *      CONFIRM_CORREGIR_DUP=yes node src/scripts/corregir-pagos-duplicados-carga.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool } = require('../config/db');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');

const DRY_RUN = process.env.DRY_RUN === '1';
const CONFIRM = process.env.CONFIRM_CORREGIR_DUP === 'yes';

/** Pagos 12:00 UTC duplicados de cobros reales en app (carga masiva). */
const PAGOS_ANULAR = [
  // CC-236 Niky: NO incluir — el cobro app (14-ago noche) y liquidación renovación (15-ago) son distintos
  'ac9efa8b-62c2-4a22-8c62-1fa08c75dbaa', // CC-9 Migdalia 100 (14-ago)
  'c78dedfd-dd66-4cfe-94ca-034bb686e92f', // CC-9 Migdalia 100 (12-ago)
  'f411d6a2-c9d3-4cae-8e5b-fc5fcf330a3c', // CC-9 Migdalia 100 (6-ago)
  'be8712ad-dced-48bf-bfd2-482f440c759f', // CC-273 Alioska 200
  'ba5b1f86-c90f-4fda-989a-5d51789e27fe', // CC-276 Jacqueline 200
  'cd0ad28b-8b1e-4058-8572-ee33374baa4b', // CC-110 Elda 100
];

(async () => {
  if (!DRY_RUN && !CONFIRM) {
    console.error('Ejecute con CONFIRM_CORREGIR_DUP=yes o DRY_RUN=1');
    process.exit(1);
  }

  const conn = await getConnection();
  const afectados = new Set();

  try {
    for (const pagoId of PAGOS_ANULAR) {
      const [rows] = await conn.execute(
        `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, c.nombre_completo, c.cedula
         FROM Pagos pg
         JOIN Prestamos p ON pg.prestamo_id = p.id
         JOIN Clientes c ON p.cliente_id = c.id
         WHERE pg.id = ? AND pg.deleted_at IS NULL LIMIT 1`,
        [pagoId]
      );
      if (!rows.length) {
        console.warn('Omitido (no existe o ya anulado):', pagoId);
        continue;
      }
      const p = rows[0];
      console.log(
        `${DRY_RUN ? '[DRY] ' : ''}Anular ${p.cedula} ${p.nombre_completo} C$ ${Number(p.monto_pagado)} (${p.fecha_pago}) → ${pagoId}`
      );
      if (!DRY_RUN) {
        await conn.beginTransaction();
        await conn.execute(
          `UPDATE Pagos SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1 WHERE id = ?`,
          [pagoId]
        );
        await recalcularSaldoPrestamoDesdePagos(conn, p.prestamo_id);
        await conn.commit();
        afectados.add(p.prestamo_id);
      }
    }

    if (!DRY_RUN) {
      console.log('\nPréstamos recalculados:', afectados.size);
      const audit = await runAuditoriaIntegridad();
      console.log('Calificación:', audit.calificacion);
      console.log('Problemas total:', audit.problemas_total);
      console.log('Duplicados día:', audit.pagos_duplicados_dia.length);
      if (audit.pagos_duplicados_dia.length) {
        for (const d of audit.pagos_duplicados_dia) {
          console.log('  -', d.cedula, d.nombre_completo, d.dia, 'pagos:', d.n_pagos);
        }
      }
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
