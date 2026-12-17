require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  const hoy = hoyISO();
  const cobs = await query(
    `SELECT id, nombre_completo, email FROM Usuarios WHERE email IN ('cobrador1','cobrador2')`
  );

  for (const cob of cobs) {
    const ag = await buildAgendaCobrador(query, cob.id, hoy);
    const visitas = ag.agenda || [];
    let montoEsperado = 0;
    for (const v of visitas) {
      if (v.tipo_visita === 'activo' || !v.tipo_visita) {
        montoEsperado += Number(v.monto_programado || 0);
      }
    }
    console.log(`\n${cob.nombre_completo} (${cob.email}) — ${hoy}`);
    console.log(`  Visitas agenda: ${visitas.length}`);
    console.log(`  Monto programado hoy (si cobrara todo): C$ ${montoEsperado.toFixed(2)}`);
    console.log(`  Resumen nube:`, ag.resumen);
  }

  await pool.end();
})();
