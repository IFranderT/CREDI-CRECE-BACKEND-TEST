require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { montoVisitaHoy, esCuotaDiaDesembolso } = require('../utils/diasCobro');
const { seleccionarCuotaAgenda, montoCobroDelDia, pendienteCuota } = require('../utils/cuotasCalendario');
const { hoyISO } = require('../utils/zonaHoraria');

async function main() {
  const hoy = hoyISO();
  const [r] = await query(
    `SELECT c.nombre_completo, p.* FROM Clientes c JOIN Prestamos p ON p.cliente_id=c.id
     WHERE c.nombre_completo LIKE '%Carlos Isabel%' LIMIT 1`
  );
  if (!r) return console.log('no encontrado');
  const cuotas = await query(
    `SELECT * FROM Cuotas_Calendario WHERE prestamo_id=? AND estado IN ('Programada','Parcial') ORDER BY fecha_programada LIMIT 5`,
    [r.id]
  );
  const cuota = seleccionarCuotaAgenda(cuotas, r, hoy, esCuotaDiaDesembolso, montoVisitaHoy);
  const montoAgenda = montoCobroDelDia(cuota, r, montoVisitaHoy);
  const montoPantallaBug = Math.max(0, montoAgenda - Number(cuota?.monto_pagado || 0));
  console.log({
    nombre: r.nombre_completo,
    monto_agenda_correcto: montoAgenda,
    cuota_monto_pagado: cuota?.monto_pagado,
    monto_pantalla_bug: montoPantallaBug,
    cuota,
  });
}

main().finally(() => pool.end());
