require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

const PID = '77c6a668-e866-4fe9-8c68-e12f174dd131';
const PAGO_ID = 'e04b392d-42a4-4c6e-8bbf-2f4c6127cf74';

async function main() {
  const p = (await query('SELECT saldo_pendiente, monto_total_pagar FROM Prestamos WHERE id = ?', [PID]))[0];
  const sum = (await query(
    'SELECT COALESCE(SUM(monto_pagado), 0) AS t FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL',
    [PID]
  ))[0];
  const pago = (await query('SELECT * FROM Pagos WHERE id = ?', [PAGO_ID]))[0];
  const cuotasMay = await query(
    `SELECT id, fecha_programada, monto_programado, monto_pagado, estado, updated_at
     FROM Cuotas_Calendario WHERE prestamo_id = ? AND fecha_programada >= '2026-05-01'
     ORDER BY fecha_programada LIMIT 5`,
    [PID]
  );

  console.log('Saldo prestamo:', p);
  console.log('Suma pagos:', sum.t);
  console.log('Esperado saldo si aplica 12.93:', (3900 - Number(sum.t)).toFixed(2));
  console.log('\nPago 12.93:', pago);
  console.log('\nCuotas mayo+:', cuotasMay);

  const users = await query(
    `SELECT id, nombre_completo, email FROM Usuarios WHERE id IN ('USER-ADMIN-1', 'COB-mq879bqw')`
  );
  const may4 = await query(
    `SELECT * FROM Cuotas_Calendario WHERE prestamo_id = ? AND DATE(fecha_programada) = '2026-05-04'`,
    [PID]
  );
  console.log('\nUsuarios:', users);
  console.log('Cuota 4 mayo (visita):', may4[0]);
}

main().finally(() => pool.end());
