const { getConnection, resolveDbConfig, pool } = require('../config/db');

async function migrate() {
  const config = resolveDbConfig();
  if (config.database !== 'ccrece-frander') {
    throw new Error(
      `Migración cancelada: DB_NAME debe ser ccrece-frander (actual: ${config.database || 'no configurado'}).`
    );
  }

  const conn = await getConnection();
  try {
    const [columns] = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Clientes'
         AND COLUMN_NAME = 'clasificacion_credito' LIMIT 1`
    );
    if (!columns.length) {
      await conn.execute(
        'ALTER TABLE Clientes ADD COLUMN clasificacion_credito VARCHAR(1) NULL'
      );
      console.log('Agregada Clientes.clasificacion_credito como columna nullable.');
    } else {
      console.log('Clientes.clasificacion_credito ya existe; no se modificaron registros.');
    }
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate().catch((error) => {
  console.error('No se completó la migración:', error.message || error.code || 'Error sin detalle disponible.');
  process.exit(1);
});
