/**
 * Completa teléfono/dirección en nube desde Saldos 19082026 (solo recuperables).
 *
 *   node src/scripts/aplicar-datos-contacto-saldos-19082026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

const UPDATES = [
  {
    codigo: 'CC-259',
    nombre: 'ADA FRANCIS ALEGRIA LINDO',
    telefono: '83552119',
    direccion: null,
  },
  {
    codigo: 'CC-272',
    nombre: 'JOSE MODESTO CARDENAS',
    telefono: '84090015',
    direccion: null,
  },
  {
    codigo: 'CC-274',
    nombre: 'EVA DEL CARMEN ESPINOZA GUTIERREZ',
    telefono: '83586967',
    direccion: 'Mercado Alfredo Lazo',
  },
  {
    codigo: 'CC-275',
    nombre: 'ROSARIO ZAVALA ROMERO',
    telefono: '57982717',
    direccion: null,
  },
  {
    codigo: 'CC-277',
    nombre: 'JADER JOSE QUINTERO AMADOR',
    telefono: '85153235',
    direccion: null,
  },
  {
    codigo: 'CC-279',
    nombre: 'MARTHA VANESSA GUTIERREZ ORTEGA',
    telefono: null,
    direccion: 'Puente Filemon Rivera 1c al Oeste',
  },
  {
    codigo: 'CC-280',
    nombre: 'DANNYS SAMAEL CERDA PERALTA',
    telefono: null,
    direccion: 'Semaforos de Enabas, 2c al Este,',
  },
];

(async () => {
  const before = await query(
    `SELECT id, nombre_completo, telefono, direccion
     FROM Clientes
     WHERE deleted_at IS NULL AND id IN (${UPDATES.map(() => '?').join(',')})
     ORDER BY id`,
    UPDATES.map((u) => u.codigo)
  );

  const results = [];
  for (const u of UPDATES) {
    const row = before.find((b) => b.id === u.codigo);
    if (!row) {
      results.push({ codigo: u.codigo, ok: false, error: 'no encontrado' });
      continue;
    }

    const sets = [];
    const params = [];
    if (u.telefono != null) {
      sets.push('telefono = ?');
      params.push(u.telefono);
    }
    if (u.direccion != null) {
      sets.push('direccion = ?');
      params.push(u.direccion);
    }
    sets.push('is_synced = 1', 'updated_at = NOW()');
    params.push(u.codigo);

    await query(`UPDATE Clientes SET ${sets.join(', ')} WHERE id = ? AND deleted_at IS NULL`, params);
    results.push({
      codigo: u.codigo,
      nombre: row.nombre_completo,
      antes: { telefono: row.telefono || '', direccion: row.direccion || '' },
      aplicado: { telefono: u.telefono, direccion: u.direccion },
      ok: true,
    });
  }

  const after = await query(
    `SELECT id AS codigo, nombre_completo, telefono, direccion
     FROM Clientes
     WHERE deleted_at IS NULL AND id IN (${UPDATES.map(() => '?').join(',')})
     ORDER BY id`,
    UPDATES.map((u) => u.codigo)
  );

  console.log(JSON.stringify({ ok: true, aplicados: results.length, results, after }, null, 2));
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
