const path = require('path');
const XLSX = require('xlsx');

const f = path.join(__dirname, '../../../Saldos de Cartera 31072026_carga.xlsx');
const wb = XLSX.readFile(f, { raw: true });
const rows = XLSX.utils.sheet_to_json(wb.Sheets['carga'], { defval: null, raw: true });

let k = 0;
for (const r of rows) {
  const c = String(r.cedula ?? '').trim();
  if (c !== '0' && c !== '') continue;
  k += 1;
  if (k === 1) {
    r.cedula = '0';
  } else {
    r.cedula = `0/${k}`;
    let nom = String(r.nombre_completo || '').trim();
    if (/\/\d+$/.test(nom)) nom = nom.replace(/\s*\/\d+$/, '').trim();
    r.nombre_completo = `${nom} /${k}`;
  }
  console.log('fix', r.codigo_cliente, r.cedula, r.nombre_completo);
}

const outWb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(rows), 'carga');
XLSX.writeFile(outWb, f);
console.log('OK', f, 'cedulas_0_ajustadas=', k);
