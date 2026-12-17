/**
 * Último día con cierres completos (recaudo nube = cierre, todos los cobradores activos).
 *   node src/scripts/ultimo-dia-cierres-completos.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { toFechaISO } = require('../utils/zonaHoraria');

const TOL = 1.01;
const COB_IDS = ['COB-mq879bqw', 'COB-mq879qxc'];

function diaISO(val) {
  return toFechaISO(val);
}

(async () => {
  const cobradores = await query(
    `SELECT u.id, u.nombre_completo
     FROM Usuarios u
     JOIN Roles r ON r.id = u.rol_id
     WHERE u.id IN (?, ?) AND u.deleted_at IS NULL
     ORDER BY u.nombre_completo`,
    COB_IDS
  );

  const diasConCierre = await query(
    `SELECT DATE(fecha_cierre) AS dia, COUNT(DISTINCT cobrador_id) AS cierres
     FROM Cierre_Caja
     WHERE deleted_at IS NULL AND cobrador_id IN (?, ?)
     GROUP BY DATE(fecha_cierre)
     HAVING cierres >= 1
     ORDER BY dia DESC`,
    COB_IDS
  );

  const resultados = [];

  for (const d of diasConCierre) {
    const dia = diaISO(d.dia);
    const { inicio, fin } = rangoDiaLocal(dia);
    const detalle = [];
    let completo = true;

    for (const cob of cobradores) {
      const [rec] = await query(
        `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS monto
         FROM Pagos
         WHERE deleted_at IS NULL AND cobrador_id = ?
           AND fecha_pago >= ? AND fecha_pago < ?`,
        [cob.id, inicio, fin]
      );
      const nPagos = Number(rec.n || 0);
      const montoPagos = Number(rec.monto || 0);

      const [cierre] = await query(
        `SELECT monto_efectivo, transacciones
         FROM Cierre_Caja
         WHERE deleted_at IS NULL AND cobrador_id = ? AND DATE(fecha_cierre) = ?
         ORDER BY fecha_cierre DESC LIMIT 1`,
        [cob.id, dia]
      );

      const tieneCierre = !!cierre;
      const montoCierre = Number(cierre?.monto_efectivo || 0);
      const txCierre = Number(cierre?.transacciones || 0);
      const calza =
        tieneCierre &&
        nPagos > 0 &&
        Math.abs(montoCierre - montoPagos) <= TOL &&
        txCierre === nPagos;

      if (nPagos > 0 && !calza) completo = false;

      detalle.push({
        cobrador: cob.nombre_completo,
        pagos: nPagos,
        recaudo: Number(montoPagos.toFixed(2)),
        cierre_monto: tieneCierre ? montoCierre : null,
        cierre_tx: tieneCierre ? txCierre : null,
        tiene_cierre: tieneCierre,
        calza,
      });
    }

    const activos = detalle.filter((x) => x.pagos > 0);
    const todosConCierre = activos.length > 0 && activos.every((x) => x.tiene_cierre && x.calza);
    // Día completo: todo cobrador que cobró tiene cierre que calza con su recaudo.
    const diaCompleto = todosConCierre;

    resultados.push({
      dia,
      completo: diaCompleto,
      activos: activos.length,
      detalle,
    });
  }

  const ultimoCompleto = resultados.find((r) => r.completo);
  const ultimos5 = resultados.filter((r) => r.completo).slice(0, 5);

  console.log(
    JSON.stringify(
      {
        ultimo_dia_cierres_completos: ultimoCompleto?.dia || null,
        ultimo_detalle: ultimoCompleto?.detalle || null,
        ultimos_5_completos: ultimos5.map((r) => ({ dia: r.dia, detalle: r.detalle })),
        dias_recientes: resultados.slice(0, 15).map((r) => ({
          dia: r.dia,
          completo: r.completo,
          vielka: r.detalle.find((d) => d.cobrador === 'Vielka'),
          alvaro: r.detalle.find((d) => d.cobrador?.includes('Cobrador 2') || d.cobrador?.includes('Álvaro')),
        })),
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
  } catch (_) {}
  process.exit(1);
});
