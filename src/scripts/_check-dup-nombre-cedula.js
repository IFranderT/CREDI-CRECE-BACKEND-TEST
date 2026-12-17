const XLSX = require('xlsx');
const path = require('path');
const p = path.join(__dirname, '../../../CrediCrece_carga_masiva_corte_27072026.xlsx');
const rows = XLSX.utils.sheet_to_json(XLSX.readFile(p).Sheets.Cartera, { defval: '' });
const byBase = new Map();
for (const r of rows) {
  const ced = String(r.cedula || '')
    .trim()
    .toUpperCase();
  if (!ced) continue;
  const base = ced.replace(/\/\d+$/, '');
  if (!byBase.has(base)) byBase.set(base, []);
  byBase.get(base).push(r);
}
const pairs = [...byBase.entries()].filter(([, v]) => v.length > 1);
console.log('pares misma cedula base:', pairs.length);
const sinMarcaNombre = [];
for (const [base, list] of pairs) {
  console.log('\nBASE', base);
  for (const r of list) {
    const nom = String(r.nombre_completo || '');
    const marca = /\(2\)|\/2|\bHNA\b|\bHNO\b|HERMANA|\(HNA\)/i.test(nom);
    console.log({ code: r.codigo_cliente, ced: r.cedula, nom, marcaNombre: marca });
    if (String(r.cedula).includes('/') && !marca) {
      sinMarcaNombre.push({ code: r.codigo_cliente, ced: r.cedula, nom });
    }
  }
}
console.log('\nCon /2 en cedula pero sin marca en nombre:', sinMarcaNombre.length);
console.log(sinMarcaNombre);
