/** Diagnóstico + arreglo de cobrador/cédula en carga 27/7 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const mysql = require('mysql2/promise');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '../../..');
const IN = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');
const CARGA16 = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [cob] = await conn.query(
    `SELECT u.id, u.email, u.nombre_completo FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id WHERE r.nombre = 'COBRADOR' AND u.activo = 1`
  );
  console.log('COBRADORES', cob);

  const wb = XLSX.readFile(IN);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets.Cartera, { defval: '' });
  const c16 = XLSX.utils.sheet_to_json(XLSX.readFile(CARGA16).Sheets.Cartera, { defval: '' });
  const cob16 = new Map(c16.map((r) => [String(r.codigo_cliente).toUpperCase(), r.cobrador_email]));

  const emails = cob.map((c) => String(c.email).toLowerCase());
  const byLocal = new Map();
  for (const c of cob) {
    const local = String(c.email).toLowerCase().split('@')[0];
    byLocal.set(local, c.email);
    if (local.includes('1') || /vielka/i.test(c.nombre_completo)) byLocal.set('cobrador1', c.email);
    if (local.includes('2')) byLocal.set('cobrador2', c.email);
  }
  // prefer exact cobrador1 / cobrador2 keys from email local-part
  for (const c of cob) {
    const local = String(c.email).toLowerCase().split('@')[0];
    byLocal.set(local, c.email);
  }

  function mapEmail(raw) {
    const s = String(raw || '')
      .trim()
      .toLowerCase();
    if (!s) return '';
    if (emails.includes(s)) return cob.find((c) => String(c.email).toLowerCase() === s).email;
    if (byLocal.has(s)) return byLocal.get(s);
    if (s.includes('1') || s.includes('vielka')) return byLocal.get('cobrador1') || emails.find((e) => e.includes('1'));
    if (s.includes('2')) return byLocal.get('cobrador2') || emails.find((e) => e.includes('2'));
    return '';
  }

  const issues = [];
  const byCed = new Map();
  for (const r of rows) {
    const code = String(r.codigo_cliente || '').toUpperCase();
    let email = mapEmail(r.cobrador_email);
    if (!email) {
      email = mapEmail(cob16.get(code));
    }
    if (!email) {
      // default: cobrador1 (Vielka) si sigue vacío
      email = byLocal.get('cobrador1') || emails[0] || '';
      issues.push({ code, tipo: 'cobrador_asignado_default', email, nom: r.nombre_completo });
    } else if (mapEmail(r.cobrador_email) !== String(r.cobrador_email || '').trim()) {
      issues.push({
        code,
        tipo: 'cobrador_normalizado',
        de: r.cobrador_email,
        a: email,
        nom: r.nombre_completo,
      });
    }
    r.cobrador_email = email;

    // días vacíos → LUNES default + flag
    if (!String(r.dias_cobro || '').trim() && !String(r.dias_mes || '').trim()) {
      r.tipo_frecuencia = 'SEMANAL';
      r.dias_cobro = 'LUNES';
      issues.push({ code, tipo: 'dias_default_LUNES', nom: r.nombre_completo });
    }

    const ced = String(r.cedula || '')
      .trim()
      .toUpperCase();
    if (ced) {
      const base = ced.replace(/\/\d+$/, '');
      if (!byCed.has(base)) byCed.set(base, []);
      byCed.get(base).push(r);
    }
  }

  // Sufijos en cédulas duplicadas
  let dupFix = 0;
  for (const [, list] of byCed) {
    if (list.length < 2) continue;
    list.sort((a, b) => String(a.codigo_cliente).localeCompare(String(b.codigo_cliente)));
    for (let i = 0; i < list.length; i++) {
      const base = String(list[i].cedula)
        .trim()
        .toUpperCase()
        .replace(/\/\d+$/, '');
      const nueva = i === 0 ? base : `${base}/${i + 1}`;
      if (String(list[i].cedula).trim().toUpperCase() !== nueva) {
        issues.push({
          code: list[i].codigo_cliente,
          tipo: 'cedula_duplicada_sufijo',
          de: list[i].cedula,
          a: nueva,
          nom: list[i].nombre_completo,
        });
        list[i].cedula = nueva;
        dupFix += 1;
      }
    }
  }

  // Contar aún problemáticos
  const stillBadCob = rows.filter((r) => {
    const e = String(r.cobrador_email || '').toLowerCase();
    return !emails.includes(e);
  });
  const stillDup = new Map();
  for (const r of rows) {
    const ced = String(r.cedula || '')
      .trim()
      .toUpperCase();
    if (!ced) continue;
    stillDup.set(ced, (stillDup.get(ced) || 0) + 1);
  }
  const dupsLeft = [...stillDup.entries()].filter(([, n]) => n > 1);

  console.log('issues', issues.length);
  console.log(JSON.stringify(issues, null, 2));
  console.log('stillBadCob', stillBadCob.length, stillBadCob.map((r) => r.codigo_cliente));
  console.log('dupsLeft', dupsLeft);
  console.log('emails usados', [...new Set(rows.map((r) => r.cobrador_email))]);

  // Reescribir Cartera + Cobradores hoja
  const headers = Object.keys(rows[0]);
  wb.Sheets.Cartera = XLSX.utils.json_to_sheet(rows, { header: headers });
  wb.Sheets.Cobradores = XLSX.utils.json_to_sheet(
    cob.map((c) => ({
      cobrador_email: c.email,
      cobrador_id: c.id,
      nombre: c.nombre_completo,
    }))
  );

  // hoja fixes
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(issues),
    'Fixes_cobrador_cedula'
  );

  XLSX.writeFile(wb, IN);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(IN)));
  } catch {
    /* ignore */
  }

  console.log('OK escrito', IN);
  console.log('filas', rows.length, 'dupFix', dupFix, 'defaultCob', issues.filter((i) => i.tipo === 'cobrador_asignado_default').length);
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
