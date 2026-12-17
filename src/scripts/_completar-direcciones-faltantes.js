/**
 * Completa direcciones faltantes desde direcciones.xlsx → TiDB + Excel carga.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const mysql = require('mysql2/promise');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '../../..');
const DIR_FILE = path.join(ROOT, 'direcciones.xlsx');
const CARGA = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');

function normNom(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\(2\)|\(HNA\)|\(HERMANA\)|\bHNA\b|\bHNO\b|\bHERMANA\b|\(2\)/gi, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function txt(v) {
  return String(v ?? '').trim();
}

(async () => {
  const dirRows = XLSX.utils.sheet_to_json(XLSX.readFile(DIR_FILE).Sheets.Hoja1, {
    defval: '',
    raw: false,
  });

  const byNo = new Map();
  const byNom = new Map();
  const byCed = new Map();
  for (const r of dirRows) {
    const no = Number(r.No);
    const dir = txt(r.direccion);
    const act = txt(r.actividad_economica);
    const tel = txt(r.telefono);
    const item = {
      no,
      direccion: dir,
      actividad: act,
      telefono: tel,
      nombre: txt(r.nombre_completo),
      cedula: txt(r.cedula).toUpperCase(),
    };
    if (Number.isFinite(no)) byNo.set(no, item);
    if (item.nombre) byNom.set(normNom(item.nombre), item);
    if (item.cedula) byCed.set(item.cedula.replace(/\/\d+$/, ''), item);
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [faltantes] = await conn.query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.direccion, c.telefono, c.actividad_economica
     FROM Clientes c
     WHERE c.deleted_at IS NULL
       AND (c.direccion IS NULL OR TRIM(c.direccion) = '')
     ORDER BY c.id`
  );

  console.log('Faltantes en nube:', faltantes.length);

  const updates = [];
  const noMatch = [];

  for (const c of faltantes) {
    const n = parseInt(String(c.id).replace(/^CC-/i, ''), 10);
    let src = byNo.get(n) || null;
    if (!src) {
      const cedBase = String(c.cedula || '')
        .toUpperCase()
        .replace(/\/\d+$/, '');
      src = byCed.get(cedBase) || null;
    }
    if (!src) src = byNom.get(normNom(c.nombre_completo)) || null;

    if (!src || !src.direccion) {
      noMatch.push({ id: c.id, nombre: c.nombre_completo });
      continue;
    }

    updates.push({
      id: c.id,
      nombre: c.nombre_completo,
      direccion: src.direccion,
      actividad: src.actividad || c.actividad_economica || null,
      telefono: src.telefono || c.telefono || null,
      desde_no: src.no,
    });
  }

  console.log('Matches:', updates.length, 'Sin match:', noMatch.length);
  console.log(JSON.stringify({ updates, noMatch }, null, 2));

  for (const u of updates) {
    await conn.query(
      `UPDATE Clientes SET
         direccion = ?,
         actividad_economica = COALESCE(NULLIF(?, ''), actividad_economica),
         telefono = COALESCE(NULLIF(?, ''), telefono),
         updated_at = NOW()
       WHERE id = ?`,
      [u.direccion, u.actividad || '', u.telefono || '', u.id]
    );
  }

  // Actualizar Excel carga
  const wb = XLSX.readFile(CARGA);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets.Cartera, { defval: '' });
  let excelFix = 0;
  for (const r of rows) {
    if (txt(r.direccion)) continue;
    const code = String(r.codigo_cliente || '').toUpperCase();
    const u = updates.find((x) => x.id === code);
    if (!u) {
      const n = parseInt(code.replace(/^CC-/, ''), 10);
      const src = byNo.get(n);
      if (src?.direccion) {
        r.direccion = src.direccion;
        if (!txt(r.actividad_economica) && src.actividad) r.actividad_economica = src.actividad;
        if (!txt(r.telefono) && src.telefono) r.telefono = src.telefono;
        excelFix += 1;
      }
      continue;
    }
    r.direccion = u.direccion;
    if (!txt(r.actividad_economica) && u.actividad) r.actividad_economica = u.actividad;
    if (!txt(r.telefono) && u.telefono) r.telefono = u.telefono;
    excelFix += 1;
  }
  const headers = Object.keys(rows[0]);
  wb.Sheets.Cartera = XLSX.utils.json_to_sheet(rows, { header: headers });
  XLSX.writeFile(wb, CARGA);

  const [quedan] = await conn.query(
    `SELECT COUNT(*) AS n FROM Clientes
     WHERE deleted_at IS NULL AND (direccion IS NULL OR TRIM(direccion) = '')`
  );

  console.log('\nActualizados en nube:', updates.length);
  console.log('Excel filas direccion rellenada:', excelFix);
  console.log('Quedan sin direccion en nube:', quedan[0].n);
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
