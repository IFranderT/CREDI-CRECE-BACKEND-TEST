/**
 * 1) Corrige "y" en dias_cobro (Lunes y Viernes → LUNES,VIERNES).
 *    No toca "15 y 30 de cada mes" (quincenal/mensual).
 * 2) Valida que la tasa del archivo (TASA GLOBAL del crédito) sea
 *    correcta: 10% por mes × (plazo_semanas / 4). NO modifica tasas.
 */
const path = require('path');
const XLSX = require('xlsx');
const { parseTasaMensualInput } = require('../utils/finanzasNube');

const SRC = path.join(__dirname, '../../../Cartera_cedicrece_16072026_CON_FECHA_ULTIMO_ABONO.xlsx');
const OUT = path.join(__dirname, '../../../Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx');

const TASA_MENSUAL = 0.1; // 10% por mes
const SEMANAS_MES = 4;
const TOL = 0.015; // tolerancia al comparar globales (1.5 puntos)

const DIAS = {
  LUNES: 'LUNES',
  MARTES: 'MARTES',
  MIERCOLES: 'MIERCOLES',
  JUEVES: 'JUEVES',
  VIERNES: 'VIERNES',
  SABADO: 'SABADO',
  DOMINGO: 'DOMINGO',
};

function normToken(p) {
  return String(p || '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function esPatronMensualQuincenal(raw) {
  const s = String(raw || '');
  return /\d+\s*y\s*\d+/i.test(s) || /cada\s*mes/i.test(s);
}

/** Corrige conectores "y" entre días; normaliza a LUNES,VIERNES */
function normalizarDiasCobro(raw) {
  const original = String(raw || '').trim();
  if (!original) return { dias: '', cambio: false, nota: 'vacio' };
  if (esPatronMensualQuincenal(original)) {
    return { dias: original, cambio: false, nota: 'mensual_quincenal_sin_tocar' };
  }

  const limpio = original.replace(/\by\b/gi, ',');
  const partes = limpio.split(/[,;|/+\s]+/).map(normToken).filter(Boolean);
  const out = [];
  const desconocidos = [];
  for (const p of partes) {
    if (DIAS[p]) {
      if (!out.includes(DIAS[p])) out.push(DIAS[p]);
    } else if (p && p !== 'Y') {
      desconocidos.push(p);
    }
  }
  const dias = out.join(',');
  const cambio = dias !== original.replace(/\s+/g, '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    || /y/i.test(original)
    || original !== dias;
  // simpler cambio flag:
  const cambioReal = dias !== original;
  return {
    dias: dias || original,
    cambio: cambioReal && out.length > 0,
    nota: desconocidos.length ? `tokens_raros:${desconocidos.join('|')}` : 'ok',
    original,
  };
}

/** La tasa del Excel = tasa GLOBAL. Esperada = 10% × (plazo/4). */
function revisarTasaGlobal(tasaRaw, plazoSemanas) {
  const plazo = Math.max(0, Math.floor(Number(plazoSemanas) || 0));
  const meses = plazo / SEMANAS_MES;
  const tasaArchivo = parseTasaMensualInput(tasaRaw); // acepta 0.3 o 30
  const tasaGlobalEsperada = Number((TASA_MENSUAL * meses).toFixed(4));
  const diff = Number(Math.abs(tasaArchivo - tasaGlobalEsperada).toFixed(4));
  const ok = plazo > 0 && diff <= TOL;

  let estado = 'INCORRECTA';
  if (!plazo) estado = 'sin_plazo';
  else if (ok) estado = 'CORRECTA';
  else if (tasaArchivo > tasaGlobalEsperada + TOL) estado = 'MAYOR_que_esperado';
  else if (tasaArchivo < tasaGlobalEsperada - TOL) estado = 'MENOR_que_esperado';

  const pctArchivo = (tasaArchivo * 100).toFixed(2);
  const pctEsp = (tasaGlobalEsperada * 100).toFixed(2);
  const nota = !plazo
    ? 'Falta plazo_semanas'
    : ok
      ? `OK: ${pctArchivo}% = 10% × ${meses} meses (${plazo} sem / 4)`
      : `Esperado ${pctEsp}% (10%×${meses} mes) con plazo ${plazo} sem; archivo tiene ${pctArchivo}% (diff ${(diff * 100).toFixed(2)} pts)`;

  return {
    tasa_archivo: tasaArchivo,
    plazo_semanas: plazo,
    meses_financieros: Number(meses.toFixed(4)),
    tasa_global_esperada: tasaGlobalEsperada,
    diff,
    estado,
    ok,
    nota,
  };
}

function main() {
  const wb = XLSX.readFile(SRC, { cellDates: true, raw: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: true });

  let diasCambiados = 0;
  let mensualesIntocados = 0;
  const estadoCount = {};
  const ejemplosOk = [];
  const ejemplosMal = [];
  const porPlazo = {};

  for (const row of rows) {
    const nd = normalizarDiasCobro(row.dias_cobro);
    row.dias_cobro_original = nd.original || row.dias_cobro;
    if (nd.nota === 'mensual_quincenal_sin_tocar') {
      mensualesIntocados += 1;
      row.dias_cobro = nd.dias;
      row.dias_cobro_cambio = 'no (mensual/quincenal)';
    } else if (nd.cambio && nd.dias) {
      row.dias_cobro = nd.dias;
      row.dias_cobro_cambio = 'si';
      diasCambiados += 1;
    } else if (nd.dias && nd.dias !== String(row.dias_cobro || '').trim()) {
      row.dias_cobro = nd.dias;
      row.dias_cobro_cambio = 'normalizado';
      diasCambiados += 1;
    } else {
      row.dias_cobro_cambio = 'no';
    }

    const rev = revisarTasaGlobal(row.tasa_mensual, row.plazo_semanas);
    row.tasa_global_archivo = rev.tasa_archivo;
    row.meses_financieros = rev.meses_financieros;
    row.tasa_global_esperada_10pct = rev.tasa_global_esperada;
    row.tasa_global_diff = rev.diff;
    row.tasa_global_ok = rev.ok ? 'SI' : 'NO';
    row.tasa_global_estado = rev.estado;
    row.tasa_global_nota = rev.nota;

    estadoCount[rev.estado] = (estadoCount[rev.estado] || 0) + 1;

    const key = String(rev.plazo_semanas);
    if (!porPlazo[key]) {
      porPlazo[key] = { plazo: rev.plazo_semanas, esperado: rev.tasa_global_esperada, ok: 0, mal: 0 };
    }
    if (rev.ok) porPlazo[key].ok += 1;
    else porPlazo[key].mal += 1;

    if (rev.ok && ejemplosOk.length < 8) {
      ejemplosOk.push({
        No: row.No,
        nombre: String(row.nombre_completo || '').slice(0, 28),
        plazo: rev.plazo_semanas,
        global_archivo: rev.tasa_archivo,
        global_esperado: rev.tasa_global_esperada,
      });
    }
    if (!rev.ok && ejemplosMal.length < 15) {
      ejemplosMal.push({
        No: row.No,
        nombre: String(row.nombre_completo || '').slice(0, 28),
        plazo: rev.plazo_semanas,
        global_archivo: rev.tasa_archivo,
        global_esperado: rev.tasa_global_esperada,
        diff: rev.diff,
        estado: rev.estado,
      });
    }
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, ws, 'Cartera');
  XLSX.writeFile(outWb, OUT);

  const okTotal = estadoCount.CORRECTA || 0;
  const malTotal = rows.length - okTotal;

  console.log('=== DIAS + VALIDACION TASA GLOBAL (sin cambiar tasas) ===');
  console.log('Regla: tasa_global = 10% × (plazo_semanas / 4)');
  console.log('Entrada:', SRC);
  console.log('Salida:', OUT);
  console.log({ diasCambiados, mensualesIntocados, total: rows.length, tasa_ok: okTotal, tasa_mal: malTotal });
  console.log('\nEstados tasa global:', estadoCount);
  console.log('\nPor plazo (esperado = 0.1 × plazo/4):');
  Object.values(porPlazo)
    .sort((a, b) => a.plazo - b.plazo)
    .forEach((p) => {
      console.log(
        `  ${String(p.plazo).padStart(2)} sem → esperado ${(p.esperado * 100).toFixed(1)}% | OK ${p.ok} | MAL ${p.mal}`
      );
    });
  console.log('\nEjemplos CORRECTA:');
  for (const e of ejemplosOk) console.log(' ', e);
  console.log('\nEjemplos INCORRECTA:');
  for (const e of ejemplosMal) console.log(' ', e);
}

main();
