require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function main() {
  const [r] = await query(`
    SELECT COUNT(*) n, AVG(cnt) avg_pagos, MAX(cnt) max_pagos FROM (
      SELECT prestamo_id, COUNT(*) cnt FROM Pagos WHERE deleted_at IS NULL GROUP BY prestamo_id
    ) t`);
  console.log('Pagos por prestamo:', r);

  const samp = await query(`
    SELECT c.nombre_completo, p.monto_total_pagar, p.saldo_pendiente,
           (SELECT SUM(monto_pagado) FROM Pagos pg WHERE pg.prestamo_id=p.id AND pg.deleted_at IS NULL) pagos,
           (SELECT SUM(monto_pagado) FROM Cuotas_Calendario cc WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) cuotas,
           (SELECT COUNT(*) FROM Pagos pg WHERE pg.prestamo_id=p.id AND pg.deleted_at IS NULL) n_pagos
    FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
    WHERE p.estado='Activo' AND p.deleted_at IS NULL LIMIT 5`);
  samp.forEach((x) => console.log(JSON.stringify(x)));

  const [dup] = await query(`
    SELECT COUNT(*) n FROM (
      SELECT prestamo_id, DATE(fecha_pago) d, COUNT(*) c FROM Pagos WHERE deleted_at IS NULL
      GROUP BY prestamo_id, DATE(fecha_pago) HAVING c > 1
    ) t`);
  console.log('Grupos dup pagos/dia:', dup.n);
}

main().finally(() => pool.end());
