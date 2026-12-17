/** Verificación post-carga: Excel 27/7 vs TiDB */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');

const EXCEL = path.join(__dirname, '../../../CrediCrece_carga_masiva_corte_27072026.xlsx');

(async () => {
  const rows = XLSX.utils.sheet_to_json(XLSX.readFile(EXCEL).Sheets.Cartera, { defval: '' });
  const excelByCode = new Map(
    rows.map((r) => [String(r.codigo_cliente || '').toUpperCase(), r])
  );

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [[c]] = await conn.query(`SELECT COUNT(*) n FROM Clientes WHERE deleted_at IS NULL`);
  const [[p]] = await conn.query(
    `SELECT COUNT(*) n FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo'`
  );
  const [[pp]] = await conn.query(
    `SELECT COUNT(*) n FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Pagado'`
  );
  const [[pg]] = await conn.query(`SELECT COUNT(*) n FROM Pagos WHERE deleted_at IS NULL`);
  const [[cu]] = await conn.query(`SELECT COUNT(*) n FROM Cuotas_Calendario WHERE deleted_at IS NULL`);
  const [[rc]] = await conn.query(`SELECT COUNT(*) n FROM Ruta_Clientes`);

  const [porCob] = await conn.query(
    `SELECT u.email, u.nombre_completo, COUNT(*) n
     FROM Clientes c
     JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL
     GROUP BY u.email, u.nombre_completo
     ORDER BY u.email`
  );

  const [[sumSaldo]] = await conn.query(
    `SELECT ROUND(SUM(saldo_pendiente),2) s FROM Prestamos WHERE deleted_at IS NULL AND estado='Activo'`
  );
  const [[sumPag]] = await conn.query(
    `SELECT ROUND(SUM(monto_pagado),2) s FROM Pagos WHERE deleted_at IS NULL`
  );

  // Comparar fila a fila por codigo_cliente = Clientes.id
  const [dbRows] = await conn.query(
    `SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.cobrador_id, u.email AS cobrador_email,
            p.saldo_pendiente, p.monto_desembolsado, p.estado, p.plazo_semanas, p.dias_de_cobro,
            p.periodicidad,
            (SELECT ROUND(SUM(monto_pagado),2) FROM Pagos pg
             WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagado
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.deleted_at IS NULL
     ORDER BY c.id`
  );

  const dbByCode = new Map(dbRows.map((r) => [String(r.codigo).toUpperCase(), r]));

  let faltanEnNube = [];
  let extraEnNube = [];
  let diffSaldo = [];
  let sinPrestamo = [];
  let sinCobrador = [];
  let cedDupExact = [];

  for (const [code, ex] of excelByCode) {
    const db = dbByCode.get(code);
    if (!db) {
      faltanEnNube.push(code);
      continue;
    }
    if (!db.estado) sinPrestamo.push(code);
    if (!db.cobrador_email) sinCobrador.push(code);
    const salEx = Number(ex.saldo_pendiente);
    const salDb = Number(db.saldo_pendiente);
    if (Number.isFinite(salEx) && Number.isFinite(salDb) && Math.abs(salEx - salDb) > 1) {
      diffSaldo.push({
        code,
        excel: salEx,
        nube: salDb,
        diff: Number((salDb - salEx).toFixed(2)),
        nom: db.nombre_completo,
      });
    }
  }
  for (const code of dbByCode.keys()) {
    if (!excelByCode.has(code)) extraEnNube.push(code);
  }

  // cédulas exactas duplicadas
  const cedMap = new Map();
  for (const r of dbRows) {
    const ced = String(r.cedula || '')
      .trim()
      .toUpperCase();
    if (!ced) continue;
    if (!cedMap.has(ced)) cedMap.set(ced, []);
    cedMap.get(ced).push(r.codigo);
  }
  for (const [ced, ids] of cedMap) {
    if (ids.length > 1) cedDupExact.push({ ced, ids });
  }

  // pares /2
  const conSufijo = dbRows.filter((r) => /\/\d+$/.test(String(r.cedula || '')));

  // integridad saldo vs pagos
  const [descuadre] = await conn.query(
    `SELECT p.id, c.nombre_completo, p.monto_total_pagar, p.saldo_pendiente,
            ROUND(COALESCE(SUM(pg.monto_pagado),0),2) AS sum_pagos,
            ROUND(p.monto_total_pagar - COALESCE(SUM(pg.monto_pagado),0),2) AS saldo_esp
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Pagos pg ON pg.prestamo_id = p.id AND pg.deleted_at IS NULL
     WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
     GROUP BY p.id, c.nombre_completo, p.monto_total_pagar, p.saldo_pendiente
     HAVING ABS(p.saldo_pendiente - (p.monto_total_pagar - COALESCE(SUM(pg.monto_pagado),0))) > 1
     LIMIT 20`
  );

  const excelSum = rows.reduce((s, r) => s + (Number(r.saldo_pendiente) || 0), 0);

  const resumen = {
    excel_filas: rows.length,
    nube: {
      clientes: Number(c.n),
      prestamos_activos: Number(p.n),
      prestamos_pagados: Number(pp.n),
      pagos: Number(pg.n),
      cuotas: Number(cu.n),
      ruta_clientes: Number(rc.n),
      suma_saldos: Number(sumSaldo.s),
      suma_pagos_hist: Number(sumPag.s),
    },
    excel_suma_saldos: Number(excelSum.toFixed(2)),
    por_cobrador: porCob,
    faltan_en_nube: faltanEnNube.length,
    faltan_sample: faltanEnNube.slice(0, 15),
    extra_en_nube: extraEnNube.length,
    sin_prestamo: sinPrestamo.length,
    sin_cobrador: sinCobrador.length,
    diff_saldo_gt_1: diffSaldo.length,
    diff_saldo_top: diffSaldo
      .slice()
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
      .slice(0, 10),
    cedulas_exactas_duplicadas: cedDupExact,
    fichas_con_sufijo_cedula: conSufijo.length,
    descuadres_saldo_vs_pagos: descuadre.length,
    descuadres_sample: descuadre.slice(0, 5),
  };

  console.log(JSON.stringify(resumen, null, 2));
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
