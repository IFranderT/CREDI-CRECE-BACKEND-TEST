require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const hoy = '2026-09-28';
  const { inicio, fin } = rangoDiaLocal(hoy);

  try {
    const cols = await query('SHOW COLUMNS FROM Visitas_Adicionales_Dia');
    console.log('VA cols', cols.map((c) => c.Field).join(', '));
    const rows = await query(
      `SELECT * FROM Visitas_Adicionales_Dia
       WHERE fecha = ? OR cliente_id = 'CC-274'
          OR prestamo_id IN (SELECT id FROM Prestamos WHERE cliente_id='CC-274')`,
      [hoy]
    );
    console.log('VA rows', rows);
  } catch (e) {
    console.log('VA err', e.message);
  }

  const pagos = await query(
    `SELECT id, prestamo_id, ROUND(monto_pagado,2) monto, tipo_cobro, deleted_at,
            DATE_FORMAT(fecha_pago,'%Y-%m-%d %H:%i') fecha
     FROM Pagos
     WHERE prestamo_id IN (SELECT id FROM Prestamos WHERE cliente_id='CC-274')
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [inicio, fin]
  );
  console.log('pagos hoy (inc deleted)', pagos);

  // ¿Cuotas_Calendario locales en nube?
  try {
    const cuotas = await query(
      `SELECT id, prestamo_id, estado, ROUND(monto_programado,2) prog, ROUND(monto_pagado,2) pag,
              DATE_FORMAT(fecha_programada,'%Y-%m-%d') fecha
       FROM Cuotas_Calendario
       WHERE prestamo_id IN (SELECT id FROM Prestamos WHERE cliente_id='CC-274')
         AND deleted_at IS NULL
       ORDER BY fecha_programada DESC LIMIT 30`
    );
    console.log('cuotas', cuotas);
  } catch (e) {
    console.log('cuotas err', e.message);
  }

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
