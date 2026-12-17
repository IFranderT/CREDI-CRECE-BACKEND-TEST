/**
 * Verifica saldos form 6-8-26 vs nube (post-aplicación). Solo lectura.
 *   node src/scripts/verificar-saldos-form-6-8-vs-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const FILE = path.join(__dirname, '../../../6-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Verificacion_saldos_form_6-8-vs-nube.xlsx');
const TOL = 1.01;
const IDS_RENOV = new Set([37, 104, 16, 17, 166]);

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

async function main() {
  const rows = XLSX.utils.sheet_to_json(
    XLSX.readFile(FILE, { raw: true }).Sheets.Hoja1 ||
      XLSX.readFile(FILE, { raw: true }).Sheets[
        XLSX.readFile(FILE, { raw: true }).SheetNames[0]
      ],
    { defval: null, raw: true }
  );

  const form = rows
    .map((r, i) => ({
      fila: i + 1,
      id: r['ID del Cliente'],
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      obs: r.Observaciones || null,
    }))
    .filter((p) => p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo,
           p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_total_pagar,
           p.monto_desembolsado, p.fecha_desembolso, p.numero_recibo_fisico,
           p.renovacion_previa_id
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Activo', 'Pagado', 'Cerrado por Renovación')
    ORDER BY p.fecha_desembolso DESC
  `);

  // Prefer Activo; si no hay, el más reciente Pagado
  const activos = new Map();
  const pagadosRecientes = new Map();
  for (const c of cloud) {
    const key = String(c.codigo).toUpperCase();
    const m = String(c.codigo).match(/(\d+)/);
    const keys = [key];
    if (m) {
      keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    }
    for (const k of keys) {
      if (c.estado === 'Activo') {
        if (!activos.has(k)) activos.set(k, c);
      } else if (c.estado === 'Pagado' || c.estado === 'Cerrado por Renovación') {
        if (!pagadosRecientes.has(k)) pagadosRecientes.set(k, c);
      }
    }
  }

  const resolve = (id) => {
    const keys = [
      String(id).toUpperCase(),
      String(Number(id)),
      `CC-${Number(id)}`,
      `CC-${id}`,
    ];
    for (const k of keys) {
      if (activos.has(k)) return activos.get(k);
    }
    for (const k of keys) {
      if (pagadosRecientes.has(k)) return pagadosRecientes.get(k);
    }
    return null;
  };

  const detalle = [];
  let calzan = 0;
  let no = 0;

  for (const p of form) {
    const idNum = Number(p.id);
    const esRenov = IDS_RENOV.has(idNum);
    const match = resolve(p.id);
    if (!match) {
      no += 1;
      detalle.push({
        ...p,
        codigo: null,
        es_renovacion_recibo: esRenov ? 'SI' : 'NO',
        saldo_nube: null,
        estado_nube: null,
        calza: false,
        resultado: 'NO_EN_NUBE',
        saldo_correcto_nube: null,
        nota: 'Sin préstamo en nube',
      });
      continue;
    }

    const saldoNube = money(match.saldo_pendiente);
    const saldoForm = Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null;

    // Para renovaciones: form saldo 0 (liquidó / cerró); nube tiene NUEVO activo con total − 0
    // Tras renovación el form "saldo" era post-liq del viejo (0), no el del nuevo.
    // Calce esperado:
    // - No renov: saldo_nube ≈ saldo_form (post-pago form)
    // - Renov con form liqu: form saldo 0; nube Activo del NUEVO con saldo = total_nuevo (no 0)
    //   → NO se exige form 0 vs nuevo. Se marca como esperado distinto (OK_RENOV_NUEVO_SALDO)
    // - Caso Victor: form 100 erróneo; nube post-pago correcta

    let calza = false;
    let resultado = '';
    let nota = '';
    let saldoCorrecto = saldoNube;

    if (esRenov) {
      // Crédito anterior pagado; activo es el nuevo
      if (match.estado === 'Activo' && match.renovacion_previa_id) {
        // form decía 0 o residual tras liquidar viejo
        calza = true; // no comparar saldo_form 0 con total del nuevo
        resultado = 'OK_RENOV_CREDITO_NUEVO';
        nota = `Renovación aplicada. Form saldo post-liq viejo=${saldoForm}. Saldo real del NUEVO crédito en nube: ${saldoNube} (recibo ${match.numero_recibo_fisico || '—'}).`;
        saldoCorrecto = saldoNube;
      } else if (match.estado === 'Pagado' && saldoForm != null && saldoForm <= TOL) {
        calza = true;
        resultado = 'OK_RENOV_VIEJO_PAGADO';
        nota = 'Crédito anterior pagado por simulación; el activo nuevo se busca aparte';
      } else {
        // fallback compare
        calza = saldoForm == null || Math.abs(saldoNube - saldoForm) <= TOL;
        resultado = calza ? 'OK' : 'DESCUADRE';
        nota = calza ? 'Calza' : `Form ${saldoForm} vs nube ${saldoNube}`;
      }
    } else {
      // cobro normal: post-pago form ≈ nube
      const liq =
        (saldoForm != null && saldoForm <= TOL) ||
        match.estado === 'Pagado' ||
        saldoNube <= TOL;
      if (liq && (saldoNube <= TOL || match.estado === 'Pagado') && saldoForm != null && saldoForm <= TOL) {
        calza = true;
        resultado = 'OK_LIQUIDADO';
        nota = 'Liquidado / saldo 0';
      } else if (saldoForm == null) {
        calza = true;
        resultado = 'OK_SIN_SALDO_FORM';
        nota = `Sin saldo en form; nube ${saldoNube}`;
      } else if (Math.abs(saldoNube - saldoForm) <= TOL) {
        calza = true;
        resultado = 'OK_CALZA';
        nota = 'Saldo form = saldo nube';
      } else {
        // Casos conocidos / error de digitación en form
        calza = false;
        resultado = 'DESCUADRE';
        nota = `Form dice ${saldoForm}; nube (correcta) ${saldoNube}. Dif ${money(saldoNube - saldoForm)}`;
        if (idNum === 5 && p.obs && /6875|6,?875/i.test(String(p.obs))) {
          nota += ' (form mal enviado; obs ya dice 6,875)';
        }
      }
    }

    if (calza) calzan += 1;
    else no += 1;

    detalle.push({
      fila: p.fila,
      id_form: p.id,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      pago_form: p.pago,
      saldo_form: saldoForm,
      saldo_nube: saldoNube,
      estado_nube: match.estado,
      recibo_fisico: match.numero_recibo_fisico,
      es_renovacion_recibo: esRenov ? 'SI' : 'NO',
      renovacion_previa: match.renovacion_previa_id ? 'SI' : 'NO',
      calza,
      resultado,
      saldo_correcto_nube: saldoCorrecto,
      nota,
      usuario: p.usuario,
      obs: p.obs,
    });
  }

  // Enriquecer renov: asegurar fila del crédito NUEVO
  for (const d of detalle) {
    if (d.es_renovacion_recibo !== 'SI') continue;
    if (d.estado_nube === 'Activo' && d.renovacion_previa === 'SI') continue;
    const act = resolve(d.id_form);
    if (act && act.estado === 'Activo') {
      d.saldo_nube = money(act.saldo_pendiente);
      d.estado_nube = act.estado;
      d.recibo_fisico = act.numero_recibo_fisico;
      d.renovacion_previa = act.renovacion_previa_id ? 'SI' : 'NO';
      d.saldo_correcto_nube = money(act.saldo_pendiente);
      d.resultado = 'OK_RENOV_CREDITO_NUEVO';
      d.calza = true;
      d.nota = `Renovación. Form post-liq=${d.saldo_form}. Saldo NUEVO en nube: ${d.saldo_nube}`;
    }
  }

  // recalcular counts
  calzan = detalle.filter((d) => d.calza).length;
  no = detalle.filter((d) => !d.calza).length;
  const descuadres = detalle.filter((d) => !d.calza);

  const xwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet([
      {
        total_filas: detalle.length,
        calzan,
        no_calzan: no,
        descuadres: descuadres.length,
      },
    ]),
    'Resumen'
  );
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(detalle), 'Detalle');
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(descuadres.length ? descuadres : [{ ok: 1, msg: 'Ninguno' }]),
    'Descuadres'
  );
  XLSX.writeFile(xwb, OUT);

  console.log(
    JSON.stringify(
      {
        total: detalle.length,
        calzan,
        no_calzan: no,
        descuadres: descuadres.map((d) => ({
          codigo: d.codigo,
          nombre: d.nombre_form,
          pago: d.pago_form,
          saldo_form: d.saldo_form,
          saldo_nube_correcto: d.saldo_correcto_nube,
          estado: d.estado_nube,
          resultado: d.resultado,
          nota: d.nota,
          obs: d.obs,
        })),
        renov_saldos_nuevos: detalle
          .filter((d) => d.es_renovacion_recibo === 'SI')
          .map((d) => ({
            codigo: d.codigo,
            nombre: d.nombre_form,
            saldo_form_post_liq: d.saldo_form,
            saldo_nube_credito_nuevo: d.saldo_nube,
            recibo: d.recibo_fisico,
          })),
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});
