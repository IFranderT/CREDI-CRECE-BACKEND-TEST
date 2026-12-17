/**
 * Corrige CC-21 Oliveyda /2: cédula = titular CC-150 + /2
 *   4410111890002M/2
 *
 *   node src/scripts/corregir-cedula-oliveyda-cc21.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { normalizarCedula, validarCedula } = require('../utils/cedulaNic');

const TITULAR = 'CC-150';
const SEGUNDO = 'CC-21';

(async () => {
  const rows = await query(
    `SELECT id, nombre_completo, cedula, telefono, direccion
     FROM Clientes
     WHERE deleted_at IS NULL AND id IN (?, ?)
     ORDER BY id`,
    [SEGUNDO, TITULAR]
  );
  const titular = rows.find((r) => r.id === TITULAR);
  const segundo = rows.find((r) => r.id === SEGUNDO);
  if (!titular || !segundo) {
    throw new Error('No se encontraron CC-150 y/o CC-21');
  }

  const base = normalizarCedula(titular.cedula).replace(/\/\d+$/, '');
  const val = validarCedula(base);
  if (!val.ok || !base || val.aviso) {
    throw new Error(`Cédula titular inválida: ${titular.cedula} → ${JSON.stringify(val)}`);
  }

  const nueva = `${base}/2`;
  const conflict = await query(
    `SELECT id, nombre_completo, cedula FROM Clientes
     WHERE deleted_at IS NULL AND id <> ?
       AND REPLACE(REPLACE(UPPER(IFNULL(cedula,'')),'-',''),' ','') = ?`,
    [SEGUNDO, normalizarCedula(nueva)]
  );
  if (conflict.length) {
    throw new Error(`Conflicto de cédula con: ${JSON.stringify(conflict)}`);
  }

  await query(
    `UPDATE Clientes
     SET cedula = ?, is_synced = 1, updated_at = NOW()
     WHERE id = ? AND deleted_at IS NULL`,
    [nueva, SEGUNDO]
  );

  const after = await query(
    `SELECT id AS codigo, nombre_completo, cedula, telefono, direccion
     FROM Clientes
     WHERE deleted_at IS NULL AND id IN (?, ?)
     ORDER BY id`,
    [SEGUNDO, TITULAR]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        antes: {
          titular: { codigo: titular.id, cedula: titular.cedula, nombre: titular.nombre_completo },
          segundo: { codigo: segundo.id, cedula: segundo.cedula, nombre: segundo.nombre_completo },
        },
        aplicado: { codigo: SEGUNDO, cedula: nueva },
        after,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
