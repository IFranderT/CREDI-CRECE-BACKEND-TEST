require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection } = require('../config/db');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');

async function main() {
  const conn = await getConnection();
  const [[db]] = await conn.execute('SELECT DATABASE() AS db');
  console.log('db', db);

  const [clientes] = await conn.execute(
    `SELECT id, nombre_completo, cedula, cobrador_id
     FROM Clientes
     WHERE id IN ('CC-291','CC-319')
        OR UPPER(nombre_completo) LIKE '%GLORIA%ELENA%HERNAN%'
     ORDER BY id`
  );
  console.log('clientes', JSON.stringify(clientes, null, 2));

  for (const c of clientes) {
    const [prestamos] = await conn.execute(
      `SELECT id, estado, monto_desembolsado, monto_total_pagar, saldo_pendiente,
              cuota_semanal_base, plazo_semanas, fecha_desembolso, renovacion_previa_id,
              numero_recibo_fisico
       FROM Prestamos
       WHERE cliente_id = ? AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC`,
      [c.id]
    );
    console.log('\n===', c.id, c.nombre_completo, '===');
    for (const p of prestamos) {
      const [[sumRow]] = await conn.execute(
        `SELECT COALESCE(SUM(monto_pagado),0) AS total_pagos, COUNT(*) AS n
         FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL`,
        [p.id]
      );
      const total = Number(p.monto_total_pagar || 0);
      const saldo = Number(p.saldo_pendiente || 0);
      const pagos = Number(sumRow.total_pagos || 0);
      const esperado = Math.max(0, Number((total - pagos).toFixed(2)));
      const diff = Number((saldo - esperado).toFixed(2));
      const alertaPagado =
        p.estado === 'Pagado' &&
        saldo <= 0.01 &&
        Math.abs(total - pagos) > 1.5;
      console.log(
        JSON.stringify(
          {
            prestamo_id: p.id,
            estado: p.estado,
            desembolso: Number(p.monto_desembolsado),
            total,
            saldo,
            sum_pagos: pagos,
            n_pagos: Number(sumRow.n),
            saldo_esperado: esperado,
            diff_saldo: diff,
            abs_total_vs_pagos: Number(Math.abs(total - pagos).toFixed(2)),
            dispara_alerta_estado_pagado: alertaPagado,
            plazo: p.plazo_semanas,
            cuota: Number(p.cuota_semanal_base),
            fecha: p.fecha_desembolso,
            recibo: p.numero_recibo_fisico,
            renovacion_previa_id: p.renovacion_previa_id,
          },
          null,
          2
        )
      );
      const [pagosRows] = await conn.execute(
        `SELECT id, ROUND(monto_pagado,2) AS monto, fecha_pago, cobrador_id, notas
         FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
         ORDER BY fecha_pago ASC`,
        [p.id]
      ).catch(async () => {
        const [r] = await conn.execute(
          `SELECT id, ROUND(monto_pagado,2) AS monto, fecha_pago, cobrador_id
           FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
           ORDER BY fecha_pago ASC`,
          [p.id]
        );
        return [r];
      });
      console.log('pagos', JSON.stringify(pagosRows, null, 2));

      const [logs] = await conn.execute(
        `SELECT id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior,
                nuevo_desembolso, monto_total_a_pagar, created_at
         FROM Renovaciones_Log
         WHERE prestamo_anterior_id = ? OR prestamo_nuevo_id = ?
         ORDER BY created_at DESC
         LIMIT 10`,
        [p.id, p.id]
      ).catch(() => [[]]);
      if (logs?.length) console.log('renov_log', JSON.stringify(logs, null, 2));
    }
  }

  const audit = await runAuditoriaIntegridad();
  const match = (x) => /Gloria|291|319|Hernandez|Hernández|Torrez|Torres/i.test(JSON.stringify(x));
  console.log('\n=== EN AUDITORIA APP ===');
  console.log('calificacion', audit.calificacion, 'problemas', audit.problemas_total);
  console.log(
    'saldos',
    JSON.stringify((audit.saldos_activos?.criticos || []).filter(match), null, 2)
  );
  console.log(
    'estados',
    JSON.stringify((audit.estados_inconsistentes || []).filter(match), null, 2)
  );
  console.log(
    'duplicados',
    JSON.stringify((audit.pagos_duplicados_dia || []).filter(match), null, 2)
  );
  console.log(
    'multi',
    JSON.stringify((audit.clientes_multiples_activos || []).filter(match), null, 2)
  );
  console.log(
    'rutas_dup',
    JSON.stringify((audit.rutas?.clientes_en_varias_rutas || []).filter(match), null, 2)
  );
  console.log(
    'rutas_des',
    JSON.stringify((audit.rutas?.cobrador_desalineado || []).filter(match), null, 2)
  );
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
