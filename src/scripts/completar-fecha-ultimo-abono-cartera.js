/**
 * Completa fecha_ultimo_abono faltante en la cartera limpia.
 * - Créditos nuevos (sin semanas pagadas / recién desembolsados): se deja vacío.
 * - Vencidos o con historial de pagos: se estima con la agenda de cuotas.
 * No toca TiDB ni la app; solo genera Excel.
 */
const path = require('path');
const XLSX = require('xlsx');
const {
  parseTasaMensualInput,
  calcularCuotaYDistribucion,
  generarAgendaDeCobro,
  ajustarAgendaAlMontoTotal,
} = require('../utils/finanzasNube');

const SRC = path.join(__dirname, '../../../Cartera_cedicrece_16072026_FORMATO_LIMPIO.xlsx');
const OUT = path.join(__dirname, '../../../Cartera_cedicrece_16072026_CON_FECHA_ULTIMO_ABONO.xlsx');
const REF_HOY = '2026-07-16'; // fecha de la cartera

const DIAS_ALIASES = {
  LUNES: 'LUNES', MARTES: 'MARTES', MIERCOLES: 'MIERCOLES', JUEVES: 'JUEVES',
  VIERNES: 'VIERNES', SABADO: 'SABADO', DOMINGO: 'DOMINGO',
};

function parseDias(raw) {
  const s = String(raw || '').trim();
  if (!s) return ['LUNES'];
  // Quincenal / días del mes → 2 visitas/semana equivalentes (misma lógica de interés)
  if (/cada\s*mes|\d+\s*y\s*\d+/i.test(s)) return ['LUNES', 'JUEVES'];
  const partes = s
    .replace(/\by\b/gi, ',')
    .split(/[,;|/+\s]+/)
    .map((p) =>
      String(p)
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    )
    .filter(Boolean);
  const out = [];
  for (const p of partes) {
    const d = DIAS_ALIASES[p];
    if (d && !out.includes(d)) out.push(d);
  }
  return out.length ? out : ['LUNES'];
}

function addDaysISO(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function esNuevo({ fechaDesembolso, semanas, pagado, saldo, obs, plazo }) {
  const sem = Number(semanas) || 0;
  if (sem > 0) return false;
  if (/vencid|prorroga/i.test(String(obs || ''))) return false;
  const pag = Number(pagado) || 0;
  const sal = Number(saldo) || 0;
  // Recién desembolsado y sin semanas: típico "nuevo" (aunque copien pagado=saldo por error)
  if (fechaDesembolso && fechaDesembolso >= '2026-06-25') {
    if (sem === 0 && Math.abs(pag - sal) < 0.02) return true;
    if (sem === 0 && pag <= 0.01) return true;
  }
  // Dentro del plazo y sin semanas
  if (fechaDesembolso && plazo > 0) {
    const venc = addDaysISO(fechaDesembolso, plazo * 7);
    if (sem === 0 && REF_HOY <= venc && Math.abs(pag - sal) < 0.02) return true;
  }
  return false;
}

function esVencido({ fechaDesembolso, plazo, obs, semanas }) {
  if (/vencid|prorroga/i.test(String(obs || ''))) return true;
  const sem = Number(semanas) || 0;
  if (!fechaDesembolso || !plazo) return sem > 0;
  const venc = addDaysISO(fechaDesembolso, Number(plazo) * 7);
  return REF_HOY > venc || sem > 0;
}

function estimarFechaUltimoAbono(row) {
  const capital = Number(row.monto_desembolsado) || 0;
  const plazo = Math.floor(Number(row.plazo_semanas) || 0);
  const tasa = parseTasaMensualInput(row.tasa_mensual);
  const dias = parseDias(row.dias_cobro);
  const fechaDes = String(row.fecha_desembolso || '').slice(0, 10);
  const saldo = Number(row.saldo_pendiente);
  let pagado = Number(row.monto_pagado_historico) || 0;
  let sem = Math.max(0, Math.floor(Number(row.semanas_pagadas) || 0));

  if (!(capital > 0) || !(plazo > 0) || !fechaDes) {
    return { fecha: '', metodo: 'sin_datos' };
  }

  const fin = calcularCuotaYDistribucion(capital, plazo, dias, tasa);
  const total = fin.montoTotalPagar;
  // Si pagado ≈ saldo (copia errónea), preferir pagado = total - saldo
  if (Number.isFinite(saldo) && Math.abs(pagado - saldo) < 0.02 && saldo > 0) {
    const porSaldo = Math.max(0, Number((total - saldo).toFixed(2)));
    // Solo sustituir si porSaldo es coherente y distinto
    if (porSaldo > 0.01 && Math.abs(porSaldo - pagado) > 1) {
      pagado = porSaldo;
    } else if (porSaldo <= 0.01) {
      pagado = 0;
    }
  } else if (Number.isFinite(saldo) && pagado <= 0) {
    pagado = Math.max(0, Number((total - saldo).toFixed(2)));
  }

  let agenda = generarAgendaDeCobro(fechaDes, plazo, dias, fin.cuotaPorDiaDeCobro);
  agenda = ajustarAgendaAlMontoTotal(agenda, total);
  if (!agenda.length) return { fecha: '', metodo: 'sin_agenda' };

  let nCuotas = 0;
  if (sem > 0) {
    nCuotas = Math.min(agenda.length, sem * dias.length);
  }
  if (pagado > 0.01) {
    let acum = 0;
    let nPorMonto = 0;
    for (const c of agenda) {
      acum += Number(c.monto_programado) || 0;
      nPorMonto += 1;
      if (acum >= pagado - 0.05) break;
    }
    // Si semanas dice 0 pero hay pagado, usar monto; si hay ambos, el mayor razonable
    nCuotas = Math.max(nCuotas, nPorMonto);
  }

  nCuotas = Math.min(agenda.length, Math.max(0, nCuotas));
  if (nCuotas <= 0) return { fecha: '', metodo: 'sin_cuotas_pagadas', pagado, total, sem };

  const fecha = agenda[nCuotas - 1].fecha_programada;
  return {
    fecha,
    metodo: sem > 0 ? 'semanas_y_o_monto' : 'monto_pagado',
    nCuotas,
    pagado,
    total,
    sem,
  };
}

function main() {
  const wb = XLSX.readFile(SRC, { cellDates: true, raw: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: true });

  const stats = { ya_tenia: 0, nuevo_vacio: 0, calculada_vencido: 0, calculada_historial: 0, no_pudo: 0 };
  const detalle = [];

  for (const row of rows) {
    const actual = String(row.fecha_ultimo_abono || '').trim().slice(0, 10);
    if (actual) {
      stats.ya_tenia += 1;
      row.fecha_ultimo_abono_origen = 'archivo';
      continue;
    }

    const ctx = {
      fechaDesembolso: String(row.fecha_desembolso || '').slice(0, 10),
      semanas: row.semanas_pagadas,
      pagado: row.monto_pagado_historico,
      saldo: row.saldo_pendiente,
      obs: row.Observaciones,
      plazo: row.plazo_semanas,
    };

    if (esNuevo(ctx)) {
      row.fecha_ultimo_abono = '';
      row.fecha_ultimo_abono_origen = 'nuevo_sin_abono';
      stats.nuevo_vacio += 1;
      detalle.push({ No: row.No, nombre: row.nombre_completo, accion: 'NUEVO → vacío' });
      continue;
    }

    const est = estimarFechaUltimoAbono(row);
    if (est.fecha) {
      row.fecha_ultimo_abono = est.fecha;
      row.fecha_ultimo_abono_origen = est.metodo;
      if (esVencido(ctx)) {
        stats.calculada_vencido += 1;
        detalle.push({
          No: row.No,
          nombre: String(row.nombre_completo).slice(0, 35),
          accion: `VENCIDO → ${est.fecha}`,
          nCuotas: est.nCuotas,
          metodo: est.metodo,
        });
      } else {
        stats.calculada_historial += 1;
        detalle.push({
          No: row.No,
          nombre: String(row.nombre_completo).slice(0, 35),
          accion: `HISTORIAL → ${est.fecha}`,
          nCuotas: est.nCuotas,
          metodo: est.metodo,
        });
      }
    } else {
      row.fecha_ultimo_abono = '';
      row.fecha_ultimo_abono_origen = est.metodo || 'no_calculable';
      stats.no_pudo += 1;
      detalle.push({
        No: row.No,
        nombre: String(row.nombre_completo).slice(0, 35),
        accion: `NO CALCULABLE (${est.metodo})`,
      });
    }
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, ws, 'Cartera');
  XLSX.writeFile(outWb, OUT);

  console.log('=== fecha_ultimo_abono ===');
  console.log('Entrada:', SRC);
  console.log('Salida:', OUT);
  console.log(stats);
  console.log('\nDetalle (solo los que estaban vacíos):');
  for (const d of detalle) console.log(' ', d);
}

main();
