/** Agrega (2) al nombre cuando la cédula ya tiene /2 y el nombre no está marcado. */
const path = require('path');
const XLSX = require('xlsx');

const IN = path.join(__dirname, '../../../CrediCrece_carga_masiva_corte_27072026.xlsx');
const MARCA_RE = /\(2\)|\/2|\bHNA\b|\bHNO\b|HERMANA|\(HNA\)|\(Hermana\)/i;

function yaMarcado(nom) {
  return MARCA_RE.test(String(nom || ''));
}

function marcarNombre(nom) {
  const n = String(nom || '').trim();
  if (!n) return '(2)';
  if (yaMarcado(n)) return n;
  return `${n} (2)`;
}

const wb = XLSX.readFile(IN);
const rows = XLSX.utils.sheet_to_json(wb.Sheets.Cartera, { defval: '' });
const cambios = [];

for (const r of rows) {
  const ced = String(r.cedula || '').trim();
  if (!/\/\d+$/.test(ced)) continue;
  if (yaMarcado(r.nombre_completo)) continue;
  const antes = r.nombre_completo;
  r.nombre_completo = marcarNombre(antes);
  // Si los campos de nombre están llenos y no tienen marca, no los forzamos;
  // nombre_completo es lo que ve el cobrador.
  cambios.push({
    codigo_cliente: r.codigo_cliente,
    cedula: ced,
    nombre_antes: antes,
    nombre_despues: r.nombre_completo,
  });
}

const headers = Object.keys(rows[0]);
wb.Sheets.Cartera = XLSX.utils.json_to_sheet(rows, { header: headers });

// actualizar o crear hoja de fixes
const fixName = 'Fixes_nombre_2';
if (wb.SheetNames.includes(fixName)) {
  delete wb.Sheets[fixName];
  wb.SheetNames = wb.SheetNames.filter((n) => n !== fixName);
}
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cambios), fixName);

XLSX.writeFile(wb, IN);
try {
  XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(IN)));
} catch {
  /* ignore */
}

console.log(JSON.stringify({ actualizados: cambios.length, cambios }, null, 2));
console.log('OK', IN);
