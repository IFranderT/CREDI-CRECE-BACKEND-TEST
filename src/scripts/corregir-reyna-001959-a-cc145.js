/**
 * Corrige mal clasificación del recibo 001959 (6/8):
 * NO era renovación de CC-16; era crédito NUEVO para Reyna /2 (CC-145).
 * El préstamo original CC-16 (5,000) debe seguir Activo con su saldo real.
 *
 * Dry-run:  node src/scripts/corregir-reyna-001959-a-cc145.js
 * Apply:    CONFIRM_CORREGIR_REYNA=yes node src/scripts/corregir-reyna-001959-a-cc145.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const APPLY = process.env.CONFIRM_CORREGIR_REYNA === 'yes';
const CODIGO_PRINCIPAL = 'CC-16';
const CODIGO_SLASH2 = 'CC-145';
const PRESTAMO_VIEJO = '18cf1345-17ac-4f3c-849f-b34e90e44b1c';
const PRESTAMO_20K = 'ebd6e729-c918-470e-9300-4a9782cb7d98';
const PAGO_RENOV_FALSO = 'a3fce643-3c14-4ae5-aa85-9d80b482d07b';
const RENOV_LOG = 'd720abe3-6f87-499e-b9b7-c4565fa50fee';
const RECIBO = '001959';
const SALDO_VIEJO_RESTAURAR = 3820; // 5750 − 1770 − 60 − 100 (sin el 3820 inventado de renov)

const money = (n) => Number(Number(n || 0).toFixed(2));

async function snapshot() {
  const prestamos = await query(
    `SELECT c.id codigo, p.id, p.estado, ROUND(p.monto_desembolsado,2) mon,
            ROUND(p.monto_total_pagar,2) tot, ROUND(p.saldo_pendiente,2) sal,
            p.numero_recibo_fisico, p.renovacion_previa_id, p.fecha_desembolso
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.deleted_at IS NULL AND c.id IN (?, ?)
     ORDER BY c.id, p.fecha_desembolso`,
    [CODIGO_PRINCIPAL, CODIGO_SLASH2]
  );
  const pagos = await query(
    `SELECT c.id codigo, pg.id, ROUND(pg.monto_pagado,2) monto, DATE(pg.fecha_pago) dia, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE c.id IN (?, ?) AND (pg.deleted_at IS NULL OR pg.id = ?)
     ORDER BY pg.fecha_pago`,
    [CODIGO_PRINCIPAL, CODIGO_SLASH2, PAGO_RENOV_FALSO]
  );
  const log = await query(`SELECT * FROM Renovaciones_Log WHERE id = ?`, [RENOV_LOG]);
  return { prestamos, pagos, log };
}

async function main() {
  const before = await snapshot();
  console.log('ANTES', JSON.stringify(before, null, 2));

  const plan = {
    apply: APPLY,
    pasos: [
      '1) Soft-delete pago falso de renovación C$ 3,820 sobre préstamo viejo CC-16',
      `2) Restaurar préstamo ${PRESTAMO_VIEJO} → Activo, saldo ${SALDO_VIEJO_RESTAURAR}`,
      `3) Mover préstamo 20,000 (recibo ${RECIBO}) de ${CODIGO_PRINCIPAL} → ${CODIGO_SLASH2}`,
      '4) Quitar renovacion_previa_id del préstamo 20,000 (es NUEVO en /2)',
      '5) Soft-delete Renovaciones_Log de la renovación errónea',
      '6) Bump cartera',
    ],
    resultado_esperado: {
      CC16: { activo: 'préstamo 5,000/5,750 saldo 3,820', no_activo_20k: true },
      CC145: {
        historico: '15,000 Pagado',
        activo: '20,000 total 26,000 recibo 001959 NUEVO (sin renovacion_previa)',
      },
    },
  };
  console.log('PLAN', JSON.stringify(plan, null, 2));

  if (!APPLY) {
    console.log('\nDry-run. Para aplicar: CONFIRM_CORREGIR_REYNA=yes node src/scripts/corregir-reyna-001959-a-cc145.js');
    await pool.end();
    return;
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    // 1) Anular pago de "renovación"
    await conn.execute(
      `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL`,
      [PAGO_RENOV_FALSO]
    );

    // 2) Restaurar crédito principal CC-16
    await conn.execute(
      `UPDATE Prestamos
       SET estado = 'Activo',
           saldo_pendiente = ?,
           updated_at = NOW(),
           is_synced = 1
       WHERE id = ?`,
      [SALDO_VIEJO_RESTAURAR, PRESTAMO_VIEJO]
    );

    // 3+4) Préstamo 20k → cliente /2, sin link de renovación
    const [cli2] = await conn.execute(
      `SELECT id FROM Clientes WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [CODIGO_SLASH2]
    );
    if (!cli2?.length) throw new Error(`Cliente ${CODIGO_SLASH2} no existe`);

    await conn.execute(
      `UPDATE Prestamos
       SET cliente_id = ?,
           renovacion_previa_id = NULL,
           numero_recibo_fisico = ?,
           estado = 'Activo',
           updated_at = NOW(),
           is_synced = 1
       WHERE id = ?`,
      [CODIGO_SLASH2, RECIBO, PRESTAMO_20K]
    );

    // 5) Anular log de renovación
    await conn.execute(
      `UPDATE Renovaciones_Log SET deleted_at = NOW(), updated_at = NOW() WHERE id = ?`,
      [RENOV_LOG]
    );

    await bumpCarteraVersion(conn);
    await conn.commit();
    console.log('OK corrección aplicada');
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
  }

  const after = await snapshot();
  console.log('DESPUES', JSON.stringify(after, null, 2));

  // verificación
  const v16 = after.prestamos.filter((p) => p.codigo === CODIGO_PRINCIPAL);
  const v145 = after.prestamos.filter((p) => p.codigo === CODIGO_SLASH2);
  const ok =
    v16.some((p) => p.id === PRESTAMO_VIEJO && p.estado === 'Activo' && money(p.sal) === SALDO_VIEJO_RESTAURAR) &&
    !v16.some((p) => p.id === PRESTAMO_20K) &&
    v145.some(
      (p) =>
        p.id === PRESTAMO_20K &&
        p.estado === 'Activo' &&
        money(p.mon) === 20000 &&
        !p.renovacion_previa_id
    );

  console.log(JSON.stringify({ verificacion_ok: ok }, null, 2));
  await pool.end();
  if (!ok) process.exit(2);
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
