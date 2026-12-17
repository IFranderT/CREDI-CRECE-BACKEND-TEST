require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { buildCumplimientoBatch } = require('../utils/agendaCobrador');
const { fechaCalendarioISO } = require('../utils/diasCobro');

async function main() {
  const hoy = fechaCalendarioISO();
  const cobs = await query(
    `SELECT u.id, u.nombre_completo FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE r.nombre = 'COBRADOR' AND u.activo = 1`
  );
  const batch = await buildCumplimientoBatch(query, cobs, hoy);
  console.log('Fecha:', hoy);
  for (const f of batch.cobradores) {
    if (!/vielka|cobrador 2/i.test(f.cobrador)) continue;
    console.log(
      `\n${f.cobrador}:`,
      `cobrado=${f.cobrado}`,
      `cobros_registrados=${f.cobros_registrados}`,
      `monto=${f.monto_cobrado}`
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());
