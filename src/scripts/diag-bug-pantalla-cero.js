require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { montoVisitaHoy, esCuotaDiaDesembolso } = require('../utils/diasCobro');
const { seleccionarCuotaAgenda, montoCobroDelDia } = require('../utils/cuotasCalendario');
const { hoyISO } = require('../utils/zonaHoraria');

async function main() {
  const hoy = hoyISO();
  const prestamos = await query(
    `SELECT p.id, c.nombre_completo, p.saldo_pendiente, p.cuota_semanal_base, p.dias_de_cobro, p.fecha_desembolso
     FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
     WHERE p.estado='Activo' AND p.deleted_at IS NULL`
  );
  let bugs = [];
  for (const p of prestamos) {
    const cuotas = await query(
      `SELECT * FROM Cuotas_Calendario WHERE prestamo_id=? AND estado IN ('Programada','Parcial')
       AND fecha_programada <= ? AND deleted_at IS NULL ORDER BY fecha_programada`,
      [p.id, hoy]
    );
    const cuota = seleccionarCuotaAgenda(cuotas, p, hoy, esCuotaDiaDesembolso, montoVisitaHoy);
    const montoAgenda = montoCobroDelDia(cuota, p, montoVisitaHoy);
    const montoPantalla = Math.max(0, montoAgenda - Number(cuota?.monto_pagado || 0));
    if (montoAgenda >= 5 && montoPantalla < 1) {
      bugs.push({
        nombre: p.nombre_completo,
        montoAgenda,
        cuota_pagado: cuota?.monto_pagado,
        montoPantalla,
      });
    }
  }
  console.log('Clientes con cobro correcto >=5 pero pantalla muestra <1:', bugs.length);
  bugs.slice(0, 15).forEach((b) => console.log(b));
}

main().finally(() => pool.end());
