/**
 * Agrega hoja Inconsistencias al Excel de carga masiva.
 * Uso: node src/scripts/agregar-hoja-inconsistencias-carga.js
 */
const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '../../..');
const origPath = path.join(root, 'carteraccreceoriginal.xlsx');
const srcPath = path.join(root, 'Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx');
const cargaPath = path.join(root, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const dlPath = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx'
);
const altPath = path.join(root, 'CrediCrece_carga_masiva_desde_cartera_16072026_INCONSISTENCIAS.xlsx');

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function txt(v) {
  return String(v ?? '').trim();
}

function pick(row, ...keys) {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') return row[k];
    for (const rk of Object.keys(row)) {
      if (rk.trim() === k && String(row[rk]).trim() !== '') return row[rk];
    }
  }
  return '';
}

function mapCob(raw) {
  const s = txt(raw).toLowerCase();
  if (!s) return '';
  if (s.includes('1') || s.includes('vielka') || s === 'cobrador1') return 'cobrador1';
  if (s.includes('2') || s === 'cobrador2') return 'cobrador2';
  return s;
}

function safeWrite(wb, target) {
  try {
    XLSX.writeFile(wb, target);
    console.log('OK wrote', target);
    return true;
  } catch (e) {
    console.warn('FAIL', target, e.code || e.message);
    return false;
  }
}

function applySheet(wb, inconsistencias) {
  if (wb.Sheets.Inconsistencias) {
    delete wb.Sheets.Inconsistencias;
    wb.SheetNames = wb.SheetNames.filter((x) => x !== 'Inconsistencias');
  }
  const sheet = XLSX.utils.json_to_sheet(inconsistencias, {
    header: [
      'n',
      'tipo',
      'codigo_cliente',
      'nombre',
      'campo',
      'valor_origen',
      'valor_carga',
      'detalle',
    ],
  });
  XLSX.utils.book_append_sheet(wb, sheet, 'Inconsistencias');

  const inst = XLSX.utils.sheet_to_json(wb.Sheets.Instrucciones || {}, { defval: '' });
  const filtered = inst.filter((i) => i.campo !== 'inconsistencias');
  filtered.push({
    campo: 'inconsistencias',
    nota: 'Hoja Inconsistencias: excluidos, cédulas, cobrador vacío, mapeo Vielka/cobrador2, ajuste CC-38. NO importar.',
  });
  wb.Sheets.Instrucciones = XLSX.utils.json_to_sheet(filtered);
}

function main() {
  const cargaWb = XLSX.readFile(cargaPath);
  const carga = XLSX.utils.sheet_to_json(cargaWb.Sheets.Cartera, { defval: '' });
  const excluidos = XLSX.utils.sheet_to_json(cargaWb.Sheets.Excluidos || {}, { defval: '' });
  const revisarCob = XLSX.utils.sheet_to_json(cargaWb.Sheets.Revisar_cobrador || {}, {
    defval: '',
  });
  const cedAdj = XLSX.utils.sheet_to_json(cargaWb.Sheets.Cedulas_ajustadas || {}, { defval: '' });

  const origWb = XLSX.readFile(origPath);
  const origRows = XLSX.utils.sheet_to_json(
    origWb.Sheets['Cartera Credicrece'] || origWb.Sheets[origWb.SheetNames[0]],
    { defval: '' }
  );

  const srcWb = XLSX.readFile(srcPath);
  const srcSheetName =
    srcWb.SheetNames.find((name) => /cartera/i.test(name)) || srcWb.SheetNames[0];
  const srcRows = XLSX.utils.sheet_to_json(srcWb.Sheets[srcSheetName], { defval: '' });

  const byNoOrig = new Map();
  for (const r of origRows) {
    const no = Number(pick(r, 'No'));
    if (Number.isFinite(no)) byNoOrig.set(no, r);
  }

  const byNoSrc = new Map();
  for (const r of srcRows) {
    const no = Number(pick(r, 'No', 'codigo_cliente', 'no'));
    if (Number.isFinite(no) && no > 0) byNoSrc.set(no, r);
    const cod = txt(pick(r, 'codigo_cliente')).toUpperCase();
    const m = cod.match(/^CC-?(\d+)$/);
    if (m) byNoSrc.set(parseInt(m[1], 10), r);
  }

  const inconsistencias = [];
  let seq = 0;
  const push = (row) => {
    seq += 1;
    inconsistencias.push({
      n: seq,
      tipo: row.tipo,
      codigo_cliente: row.codigo_cliente || '',
      nombre: row.nombre || '',
      campo: row.campo || '',
      valor_origen: row.valor_origen ?? '',
      valor_carga: row.valor_carga ?? '',
      detalle: row.detalle || '',
    });
  };

  push({
    tipo: 'RESUMEN',
    detalle:
      'Comparación: carteraccreceoriginal + Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA → Excel de carga. Esta hoja NO se importa.',
  });
  push({
    tipo: 'RESUMEN',
    detalle: `Filas original: ${origRows.length}. Filas fuente revisada: ${srcRows.length}. Filas carga activa: ${carga.length}. Excluidos: ${excluidos.length}.`,
  });

  for (const e of excluidos) {
    push({
      tipo: 'EXCLUIDO_CANCELADO',
      nombre: e.nombre,
      campo: 'estado/saldo',
      valor_origen: `${e.marca || e.estado || ''} / ${e.saldo}`,
      valor_carga: '(omitido)',
      detalle: e.motivo || 'Cancelado o saldo 0; no entra en carga',
    });
  }

  push({
    tipo: 'MAPEO_COBRADOR',
    campo: 'cobrador_email',
    valor_origen: 'Cobrador 1',
    valor_carga: 'cobrador1',
    detalle: 'Usuario sistema: Vielka',
  });
  push({
    tipo: 'MAPEO_COBRADOR',
    campo: 'cobrador_email',
    valor_origen: 'Cobrador 2',
    valor_carga: 'cobrador2',
    detalle: 'Usuario sistema: Cobrador 2',
  });

  for (const r of revisarCob) {
    push({
      tipo: 'COBRADOR_VACIO_ASIGNADO',
      codigo_cliente: r.codigo_cliente,
      nombre: r.nombre_completo,
      campo: 'cobrador_email',
      valor_origen: '(vacío en original)',
      valor_carga: r.cobrador_asignado || 'cobrador1',
      detalle: 'Sin cobrador en origen; asignado cobrador1 (Vielka)',
    });
  }

  for (const c of cedAdj) {
    const cod =
      carga.find((r) => txt(r.nombre_completo).toUpperCase() === txt(c.nombre).toUpperCase())
        ?.codigo_cliente || '';
    push({
      tipo: 'CEDULA_DUPLICADA',
      codigo_cliente: cod,
      nombre: c.nombre,
      campo: 'cedula',
      valor_origen: c.cedula_original,
      valor_carga: c.cedula_nueva,
      detalle: c.motivo || 'Se agregó /2 para unicidad en archivo',
    });
  }

  // Tasa en fuente revisada = global (0.30); en carga = mensual % (10). No listar fila a fila.
  push({
    tipo: 'TASA_NORMALIZADA',
    campo: 'tasa_mensual',
    valor_origen: 'tasa global en fuente (ej. 0.30 = 30%)',
    valor_carga: '10 (% mensual)',
    detalle:
      'Conversión intencional al exportar a plantilla de carga. No es error; todas las filas activas usan 10%/mes.',
  });

  let saldoSrc = 0;
  let montoSrc = 0;
  let plazoSrc = 0;
  let cobSrc = 0;
  for (const r of carga) {
    const cod = txt(r.codigo_cliente).toUpperCase();
    const numCod = parseInt(cod.replace(/^CC-/, ''), 10);
    const s = byNoSrc.get(numCod);
    if (!s) continue;
    const nombre = txt(r.nombre_completo);

    const saldoO = num(pick(s, 'saldo_pendiente'));
    const saldoC = num(r.saldo_pendiente);
    const montoO = num(pick(s, 'monto_desembolsado'));
    const montoC = num(r.monto_desembolsado);
    const plazoO = num(pick(s, 'plazo_semanas'));
    const plazoC = num(r.plazo_semanas);
    const cobO = mapCob(pick(s, 'cobrador_email'));
    const cobC = mapCob(r.cobrador_email);

    if (saldoO != null && saldoC != null && Math.abs(saldoO - saldoC) >= 0.02) {
      saldoSrc += 1;
      push({
        tipo: 'SALDO_AJUSTADO',
        codigo_cliente: cod,
        nombre,
        campo: 'saldo_pendiente',
        valor_origen: saldoO,
        valor_carga: saldoC,
        detalle:
          cod === 'CC-38'
            ? 'Ajuste manual post-auditoría: 26500 inconsistente con total 23000 (20000×6sem×10%). Corregido a 23000.'
            : 'Saldo distinto entre fuente DIAS_Y_REVISION_TASA y carga de trabajo',
      });
    }
    if (montoO != null && montoC != null && Math.abs(montoO - montoC) >= 0.02) {
      montoSrc += 1;
      push({
        tipo: 'MONTO_AJUSTADO',
        codigo_cliente: cod,
        nombre,
        campo: 'monto_desembolsado',
        valor_origen: montoO,
        valor_carga: montoC,
        detalle: 'Monto distinto entre fuente revisada y carga',
      });
    }
    if (plazoO != null && plazoC != null && plazoO !== plazoC) {
      plazoSrc += 1;
      push({
        tipo: 'PLAZO_AJUSTADO',
        codigo_cliente: cod,
        nombre,
        campo: 'plazo_semanas',
        valor_origen: plazoO,
        valor_carga: plazoC,
        detalle: 'Plazo distinto entre fuente revisada y carga',
      });
    }
    if (cobO && cobC && cobO !== cobC) {
      cobSrc += 1;
      push({
        tipo: 'COBRADOR_DIFERENTE',
        codigo_cliente: cod,
        nombre,
        campo: 'cobrador_email',
        valor_origen: pick(s, 'cobrador_email'),
        valor_carga: r.cobrador_email,
        detalle: 'Cobrador distinto tras mapeo a usuarios del sistema',
      });
    }
  }

  // Garantizar CC-38 documentado aunque fuente y carga ya coincidan en algún snapshot
  if (!inconsistencias.some((i) => i.codigo_cliente === 'CC-38' && i.tipo === 'SALDO_AJUSTADO')) {
    const c38 = carga.find((r) => txt(r.codigo_cliente).toUpperCase() === 'CC-38');
    const s38 = byNoSrc.get(38);
    const o38 = byNoOrig.get(38);
    push({
      tipo: 'SALDO_AJUSTADO',
      codigo_cliente: 'CC-38',
      nombre: c38?.nombre_completo || '',
      campo: 'saldo_pendiente',
      valor_origen: num(pick(s38 || o38 || {}, 'saldo_pendiente')) ?? 26500,
      valor_carga: num(c38?.saldo_pendiente) ?? 23000,
      detalle:
        'Ajuste manual post-auditoría: 26500 inconsistente con total 23000 (20000×6sem×10%). Corregido a 23000.',
    });
  }

  let saldoOrigDiff = 0;
  let plazoOrigDiff = 0;
  let tasaOrigDiff = 0;
  for (const r of carga) {
    const numCod = parseInt(String(r.codigo_cliente).replace(/^CC-/i, ''), 10);
    const o = byNoOrig.get(numCod);
    if (!o) continue;
    const saldoO = num(pick(o, 'saldo_pendiente'));
    const saldoC = num(r.saldo_pendiente);
    const plazoO = num(pick(o, 'plazo_semanas'));
    const plazoC = num(r.plazo_semanas);
    const tasaO = num(pick(o, 'tasa_mensual'));
    const tasaC = num(r.tasa_mensual);
    if (saldoO != null && saldoC != null && Math.abs(saldoO - saldoC) >= 0.02) saldoOrigDiff += 1;
    if (plazoO != null && plazoC != null && plazoO !== plazoC) plazoOrigDiff += 1;
    if (tasaO != null && tasaC != null && Math.abs(tasaO - tasaC) >= 0.01) tasaOrigDiff += 1;
  }

  push({
    tipo: 'RESUMEN_VS_ORIGINAL_CRUDO',
    detalle: `Vs carteraccreceoriginal (antes de revisión tasas/días): ${saldoOrigDiff} saldos distintos, ${plazoOrigDiff} plazos distintos, ${tasaOrigDiff} tasas distintas. Cambios intencionales de Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.`,
  });

  push({
    tipo: 'RESUMEN',
    detalle: `Ajustes reales vs fuente revisada: saldos=${saldoSrc}, montos=${montoSrc}, plazos=${plazoSrc}, cobradores=${cobSrc}. Filas de detalle (sin RESUMEN*): ${
      inconsistencias.filter((i) => !String(i.tipo).startsWith('RESUMEN')).length
    }.`,
  });

  const wbOut = XLSX.readFile(cargaPath);
  applySheet(wbOut, inconsistencias);

  let outFile = null;
  if (safeWrite(wbOut, cargaPath)) outFile = cargaPath;
  else if (safeWrite(wbOut, altPath)) outFile = altPath;

  if (fs.existsSync(dlPath)) {
    try {
      const wbd = XLSX.readFile(dlPath);
      applySheet(wbd, inconsistencias);
      if (!safeWrite(wbd, dlPath)) {
        const dlAlt = path.join(
          process.env.USERPROFILE || '',
          'Downloads',
          'CrediCrece_carga_masiva_desde_cartera_16072026_INCONSISTENCIAS.xlsx'
        );
        safeWrite(wbOut, dlAlt);
      }
    } catch (e) {
      console.warn('Downloads omitido:', e.message);
    }
  }

  const porTipo = inconsistencias.reduce((a, i) => {
    a[i.tipo] = (a[i.tipo] || 0) + 1;
    return a;
  }, {});

  console.log(
    JSON.stringify(
      {
        outFile,
        totalFilas: inconsistencias.length,
        porTipo,
        ajustesFuente: inconsistencias.filter((i) => i.tipo === 'AJUSTE_VS_FUENTE_REVISADA'),
      },
      null,
      2
    )
  );

  for (const p of [cargaPath, altPath, dlPath]) {
    if (!fs.existsSync(p)) continue;
    try {
      const names = XLSX.readFile(p).SheetNames;
      console.log(
        path.basename(p),
        names.includes('Inconsistencias') ? '→ TIENE Inconsistencias' : '→ sin hoja'
      );
    } catch (e) {
      console.log(path.basename(p), 'locked?', e.code);
    }
  }
}

main();
