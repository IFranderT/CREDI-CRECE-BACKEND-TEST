require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function main() {
  const [a] = await query(`
    SELECT COUNT(*) n FROM Prestamos
    WHERE estado='Activo' AND deleted_at IS NULL AND saldo_pendiente BETWEEN 0.01 AND 1`);
  const [b] = await query(`
    SELECT COUNT(*) n FROM Cuotas_Calendario cc
    JOIN Prestamos p ON p.id=cc.prestamo_id
    WHERE p.estado='Activo' AND cc.deleted_at IS NULL
      AND cc.estado IN ('Programada','Parcial') AND cc.monto_programado < 1`);
  const [c] = await query(`
    SELECT COUNT(*) n FROM Cuotas_Calendario cc
    JOIN Prestamos p ON p.id=cc.prestamo_id
    WHERE p.estado='Activo' AND cc.deleted_at IS NULL AND cc.monto_programado = 0`);
  const [d] = await query(`
    SELECT COUNT(*) n FROM Prestamos
    WHERE estado='Activo' AND deleted_at IS NULL AND cuota_semanal_base < 5`);

  console.log('Saldos 0.01-1:', a.n);
  console.log('Cuotas pendientes monto_programado < 1:', b.n);
  console.log('Cuotas monto_programado = 0:', c.n);
  console.log('Prestamos cuota_semanal_base < 5:', d.n);

  const samp = await query(`
    SELECT c.nombre_completo, p.saldo_pendiente, p.cuota_semanal_base, p.monto_total_pagar,
           cc.monto_programado, cc.monto_pagado, cc.estado AS cuota_estado
    FROM Prestamos p
    JOIN Clientes c ON c.id=p.cliente_id
    LEFT JOIN Cuotas_Calendario cc ON cc.prestamo_id=p.id
      AND cc.estado IN ('Programada','Parcial') AND cc.deleted_at IS NULL
    WHERE p.estado='Activo' AND p.deleted_at IS NULL
      AND (p.saldo_pendiente BETWEEN 0.01 AND 5 OR p.cuota_semanal_base < 5
           OR cc.monto_programado < 5 OR cc.monto_programado IS NULL)
    ORDER BY p.saldo_pendiente ASC
    LIMIT 20`);
  console.log('\nMuestra problemas:');
  samp.forEach((r) =>
    console.log(
      `  ${String(r.nombre_completo).slice(0, 30)} | saldo=${r.saldo_pendiente} | base=${r.cuota_semanal_base} | cuota=${r.monto_programado}`
    )
  );
}

main().finally(() => pool.end());
