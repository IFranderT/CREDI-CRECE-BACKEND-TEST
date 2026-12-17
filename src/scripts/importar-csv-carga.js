/**
 * Valida e importa CSV de carga masiva a TiDB.
 *
 * Uso:
 *   node src/scripts/importar-csv-carga.js ruta/al/archivo.csv           # solo validar
 *   node src/scripts/importar-csv-carga.js ruta/al/archivo.csv --apply   # importar
 *   node src/scripts/importar-csv-carga.js ruta/al/archivo.csv --apply --optimizar
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { query, getConnection, pool } = require('../config/db');
const { validarFilas, importarFilas } = require('../utils/cargaMasivaPrestamos');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');

function parseCsv(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const hdr = lines[0].split(',');

  const filas = [];
  for (let i = 1; i < lines.length; i += 1) {
    const o = {};
    let cur = '';
    let inQ = false;
    let ci = 0;
    for (let j = 0; j < lines[i].length; j += 1) {
      const c = lines[i][j];
      if (c === '"') {
        inQ = !inQ;
        continue;
      }
      if (c === ',' && !inQ) {
        o[hdr[ci]] = cur;
        cur = '';
        ci += 1;
        continue;
      }
      cur += c;
    }
    o[hdr[ci]] = cur;
    filas.push(o);
  }
  return filas;
}

async function bumpCarteraVersion() {
  const version = new Date().toISOString();
  const ex = await query(`SELECT id FROM Parametros_Globales WHERE clave = 'CARTERA_DEMO_VERSION' LIMIT 1`);
  if (ex.length) {
    await query(`UPDATE Parametros_Globales SET valor = ?, updated_at = NOW() WHERE clave = 'CARTERA_DEMO_VERSION'`, [
      version,
    ]);
  } else {
    await query(
      `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
       VALUES (?, 'CARTERA_DEMO_VERSION', ?, 'Versión cartera demo para sync app', 1)`,
      [uuidv4(), version]
    );
  }
  return version;
}

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const apply = process.argv.includes('--apply');
  const optimizar = process.argv.includes('--optimizar');
  const filePath = path.resolve(
    args[0] || path.join(__dirname, '../../../carga_masiva_desde_bd_2026-06-30.csv')
  );

  if (!fs.existsSync(filePath)) {
    console.error(`\n❌ Archivo no encontrado: ${filePath}\n`);
    process.exit(1);
  }

  console.log(`\n📄 CSV: ${filePath}`);
  const filas = parseCsv(filePath);
  console.log(`   Filas leídas: ${filas.length}`);

  const validacion = await validarFilas(filas, query);
  console.log(`\n✅ Validación:`);
  console.log(`   Válidas:  ${validacion.validas}`);
  console.log(`   Errores:  ${validacion.errores}`);
  if (validacion.errores > 0) {
    for (const e of validacion.detalle_errores.slice(0, 10)) {
      console.log(`   · fila ${e.fila} (${e.cedula || '—'}): ${(e.errores || [e.error]).join('; ')}`);
    }
    if (validacion.errores > 10) console.log(`   … y ${validacion.errores - 10} más`);
  }

  if (!apply) {
    console.log('\n👀 Vista previa (sin importar). Para aplicar: agregue --apply\n');
    await pool.end();
    process.exit(validacion.errores > 0 ? 1 : 0);
  }

  if (validacion.errores > 0) {
    console.error('\n❌ Corrija errores antes de importar.\n');
    await pool.end();
    process.exit(1);
  }

  console.log('\n⏳ Importando…');
  const resultado = await importarFilas(filas, query, getConnection, { optimizar_rutas: optimizar });
  console.log(`\n📦 Resultado importación:`);
  console.log(`   Importados: ${resultado.importados}`);
  console.log(`   Fallidos:   ${resultado.fallidos}`);
  if (resultado.fallidos > 0) {
    for (const f of resultado.detalle_fallos.slice(0, 10)) {
      console.log(`   · fila ${f.fila} (${f.cedula || '—'}): ${f.error}`);
    }
    await pool.end();
    process.exit(1);
  }

  const version = await bumpCarteraVersion();
  console.log(`\n   CARTERA_DEMO_VERSION = ${version}`);

  const audit = await runAuditoriaIntegridad();
  console.log(`\n🔍 Auditoría integridad:`);
  console.log(`   Calificación: ${audit.calificacion}`);
  console.log(`   Problemas:    ${audit.problemas_total}`);
  console.log(`   Clientes:     ${audit.resumen.clientes}`);
  console.log(`   Activos:      ${audit.resumen.prestamos_activos}`);
  if (audit.problemas_total > 0) {
    console.log(`   Saldos críticos: ${audit.saldos_activos.criticos.length}`);
    for (const c of audit.saldos_activos.criticos.slice(0, 5)) {
      console.log(`   · ${c.nombre} (${c.cedula}): ${c.issues.join('; ')}`);
    }
  }

  console.log('\n✅ Carga masiva completada.\n');
  await pool.end();
  process.exit(audit.problemas_total > 0 ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
