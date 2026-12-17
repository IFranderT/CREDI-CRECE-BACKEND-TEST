/**
 * Ajusta dias_de_cobro en nube según Saldos 19082026.xlsx
 * CC-83, CC-100, CC-145 (/2), CC-215, CC-260, CC-270
 *
 *   node src/scripts/ajustar-dias-cobro-saldos-19082026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { resolverFrecuenciaCobro } = require('../utils/frecuenciaCobro');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const FILE = path.join(__dirname, '../../../Saldos 19082026.xlsx');

const CASOS = [
  { codigo: 'CC-83', nombre_re: /LIVY MARIA BLANDON/i },
  { codigo: 'CC-100', nombre_re: /CRUZ ELENA RIVERA/i },
  { codigo: 'CC-145', nombre_re: /REYNA YASMINA RAMIREZ/i, preferHna: true },
  { codigo: 'CC-215', nombre_re: /CARLOS MANUEL OVIEDO/i },
  { codigo: 'CC-260', nombre_re: /ISMAEL GRADIS/i },
  { codigo: 'CC-270', nombre_re: /CARLOS ANTONIO LOPEZ SOZA/i },
];

function etiqueta(raw) {
  if (raw == null) return '';
  if (Array.isArray(raw)) return raw.join(', ');
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(p)) return p.join(', ');
  } catch {
    /* */
  }
  return String(raw);
}

(async () => {
  const rows = XLSX.utils.sheet_to_json(
    XLSX.readFile(FILE, { raw: true, cellDates: true }).Sheets['Hoja1'],
    { defval: null, raw: true }
  );

  const cambios = [];
  const cobradores = new Set();

  for (const caso of CASOS) {
    let archRows = rows.filter((r) => caso.nombre_re.test(String(r.nombre_completo || '')));
    if (caso.preferHna) {
      const hna = archRows.filter((r) => /HNA|HERMANA|\/\s*2/i.test(String(r.nombre_completo || '')));
      if (hna.length) archRows = hna;
    }
    const arch = archRows[0];
    if (!arch) throw new Error(`No fila archivo para ${caso.codigo}`);
    if (arch.dias_cobro == null || String(arch.dias_cobro).trim() === '') {
      throw new Error(`${caso.codigo}: dias_cobro vacío en archivo`);
    }

    const freq = resolverFrecuenciaCobro({ dias_cobro: arch.dias_cobro });
    const dias =
      freq.tipo === 'DIAS_MES' || (freq.diasMes && freq.diasMes.length)
        ? freq.diasMes
        : freq.diasParaAgenda || freq.dias;
    if (!dias || !dias.length) throw new Error(`${caso.codigo}: no se pudo parsear días "${arch.dias_cobro}"`);

    const periodicidad = freq.tipo === 'DIAS_MES' ? 'DIAS_MES' : 'SEMANAL';
    const frecuencia = dias.length;

    const prest = await query(
      `SELECT p.id, p.cliente_id, p.dias_de_cobro, p.periodicidad, p.frecuencia_semana,
              c.nombre_completo, c.cobrador_id
       FROM Prestamos p
       JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.cliente_id = ? AND p.estado = 'Activo' AND p.deleted_at IS NULL
       LIMIT 1`,
      [caso.codigo]
    );
    if (!prest.length) throw new Error(`${caso.codigo}: sin préstamo activo`);

    const p = prest[0];
    const diasJson = JSON.stringify(
      dias.map((d) => (typeof d === 'number' ? d : String(d).toUpperCase()))
    );

    await query(
      `UPDATE Prestamos
       SET dias_de_cobro = ?, periodicidad = ?, frecuencia_semana = ?,
           is_synced = 1, updated_at = NOW()
       WHERE id = ?`,
      [diasJson, periodicidad, frecuencia, p.id]
    );

    if (p.cobrador_id) cobradores.add(p.cobrador_id);

    cambios.push({
      codigo: caso.codigo,
      cliente: p.nombre_completo,
      archivo_raw: String(arch.dias_cobro),
      antes: etiqueta(p.dias_de_cobro),
      ahora: etiqueta(JSON.parse(diasJson)),
      periodicidad,
      frecuencia,
    });
  }

  await bumpCarteraVersion(null, [...cobradores]);

  console.log(JSON.stringify({ ok: true, cambios }, null, 2));
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
