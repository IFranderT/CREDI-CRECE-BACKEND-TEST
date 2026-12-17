require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { montoVisitaHoy } = require('../utils/diasCobro');

(async () => {
  const r = await query(
    `SELECT p.id, p.saldo_pendiente, p.monto_total_pagar, p.cuota_semanal_base, p.dias_de_cobro,
            p.fecha_desembolso, c.nombre_completo, c.id AS cliente_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE c.id = 'CC-162' AND p.estado = 'Activo' AND p.deleted_at IS NULL`
  );
  const p = r[0];
  console.log('Prestamo CC-162:', p);

  const pagos = await query(
    `SELECT id, monto_pagado, fecha_pago, cobrador_id FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL ORDER BY fecha_pago DESC`,
    [p.id]
  );
  console.log('Pagos:', pagos);

  const cuotas = await query(
    `SELECT fecha_programada, monto_programado, monto_pagado, estado
     FROM Cuotas_Calendario WHERE prestamo_id = ? ORDER BY fecha_programada`,
    [p.id]
  );
  const saldoCuotas = cuotas
    .filter((c) => ['Programada', 'Parcial'].includes(c.estado))
    .reduce((s, c) => s + Number(c.monto_programado) - Number(c.monto_pagado), 0);
  console.log('Saldo desde cuotas Programada/Parcial:', saldoCuotas.toFixed(2));

  const hoy = '2026-07-01';
  const dias = typeof p.dias_de_cobro === 'string' ? JSON.parse(p.dias_de_cobro) : p.dias_de_cobro;
  const montoHoy = montoVisitaHoy(
    { dias_de_cobro: dias, cuota_semanal_base: p.cuota_semanal_base, saldo_pendiente: p.saldo_pendiente },
    hoy
  );
  console.log('Monto visita hoy:', montoHoy);
  console.log('Saldo - monto hoy:', Number(p.saldo_pendiente) - montoHoy.monto);

  await pool.end();
})();
