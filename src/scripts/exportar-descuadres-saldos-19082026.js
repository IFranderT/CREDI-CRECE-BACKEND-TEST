/**
 * Excel descuadres Saldos 19082026 vs nube — con veredicto (quién tiene la razón).
 *
 * Criterio del usuario:
 *   - CC-115 María Corea: nube correcta (archivo erróneo)
 *   - CC-38 Luis Enrique: nube correcta (archivo erróneo en tasa/plazo)
 *   - CC-90 Jader: nube correcta (archivo erróneo en tasa)
 *   - CC-110 Elda: pago 12-ago aplicado → debe calzar saldo
 *
 *   node src/scripts/exportar-descuadres-saldos-19082026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const FILE_SALDOS = path.join(__dirname, '../../../Saldos 19082026.xlsx');
const OUT = path.join(__dirname, '../../../Descuadres_Saldos_19082026_vs_nube_v2.xlsx');

const money = (n) => Number(Number(n || 0).toFixed(2));

/** Veredicto operativo: qué fuente prevalece */
const CASOS = [
  {
    codigo: 'CC-110',
    tipo_original: 'SALDO',
    nombre_re: /ELDA GYSSELL DIAZ NOVOA/i,
    cedula_re: /492291/,
    fuente_correcta: 'NUBE',
    nota_veredicto:
      'Faltaba pago form 12-ago C$100; ya aplicado en nube (6680→6580). Archivo de saldos 19-08 ya calza con nube.',
  },
  {
    codigo: 'CC-115',
    tipo_original: 'SALDO',
    nombre_re: /MARIA.*COREA|COREA ZAPATA/i,
    cedula_re: /2012502760011M/i,
    fuente_correcta: 'NUBE',
    nota_veredicto:
      'Nube correcta (C$ 21,500). El archivo Saldos 19082026 tiene error (puso 22,500). No tocar nube.',
  },
  {
    codigo: 'CC-38',
    tipo_original: 'TASA_GLOBAL',
    nombre_re: /LUIS ENRIQUE GONZALEZ MENDOZA/i,
    cedula_re: /1610302930006V/i,
    fuente_correcta: 'NUBE',
    nota_veredicto:
      'Nube correcta: 33% global, 13 sem, total 26,500. El archivo erróneo pone 15% / 6 sem. No tocar nube.',
  },
  {
    codigo: 'CC-90',
    tipo_original: 'TASA_GLOBAL',
    nombre_re: /JADER JOSE MONTOYA ESCALANTE/i,
    cedula_re: /4482405870000D/i,
    fuente_correcta: 'NUBE',
    nota_veredicto:
      'Nube correcta: 23% global (implícita ~22.5% sobre total 9,800), 9 sem. El archivo erróneo pone 30%. No tocar nube.',
  },
];

function findArchRow(rows, caso) {
  return (
    rows.find((r) => caso.cedula_re.test(String(r.cedula || ''))) ||
    rows.find((r) => caso.nombre_re.test(String(r.nombre_completo || ''))) ||
    null
  );
}

function etiquetaDias(raw) {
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
  const wbIn = XLSX.readFile(FILE_SALDOS, { raw: true, cellDates: true });
  const rowsArch = XLSX.utils.sheet_to_json(wbIn.Sheets[wbIn.SheetNames[0]], {
    defval: null,
    raw: true,
  });

  const resumen = [];
  const detallePrestamo = [];
  const prorrogas = [];
  const pagos = [];
  const cuotasFechas = [];
  const instrucciones = [
    {
      Codigo: '—',
      Regla: 'Fuente de verdad',
      Detalle: 'Cuando hay conflicto, prevalece la NUBE (salvo que se indique lo contrario).',
    },
    {
      Codigo: 'CC-110',
      Regla: 'Resuelto',
      Detalle: 'Pago 12-ago C$100 aplicado + cierre Cobrador 2 ajustado. Saldo nube = 6580.',
    },
    {
      Codigo: 'CC-115',
      Regla: 'Archivo erróneo',
      Detalle: 'Corregir Excel de saldos a 21500; no cambiar nube.',
    },
    {
      Codigo: 'CC-38',
      Regla: 'Archivo erróneo',
      Detalle: 'Corregir Excel: tasa 33%, plazo 13 sem (no 15%/6). No cambiar nube.',
    },
    {
      Codigo: 'CC-90',
      Regla: 'Archivo erróneo',
      Detalle: 'Corregir Excel: tasa 23% (no 30%). Plazo 9 sem OK. No cambiar nube.',
    },
  ];

  for (const caso of CASOS) {
    const arch = findArchRow(rowsArch, caso);
    const prestamos = await query(
      `SELECT
         c.id AS codigo, c.nombre_completo, c.cedula, c.telefono, c.direccion,
         u.nombre_completo AS cobrador,
         p.id AS prestamo_id, p.estado, p.numero_recibo_fisico,
         DATE_FORMAT(CONVERT_TZ(p.fecha_desembolso,'+00:00','-06:00'),'%Y-%m-%d') AS fecha_desembolso,
         ROUND(p.monto_desembolsado,2) AS monto,
         ROUND(p.monto_total_pagar,2) AS total_pagar,
         ROUND(p.saldo_pendiente,2) AS saldo,
         ROUND(p.tasa_interes_aplicada,4) AS tasa,
         ROUND(p.cuota_semanal_base,2) AS cuota,
         p.plazo_semanas, p.dias_de_cobro, p.periodicidad, p.frecuencia_semana,
         p.renovacion_previa_id,
         COALESCE((
           SELECT SUM(h.semanas_extra) FROM Historial_Prorrogas h
           WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
         ), 0) AS semanas_prorroga,
         COALESCE((
           SELECT SUM(pg.monto_pagado) FROM Pagos pg
           WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL
         ), 0) AS total_pagado
       FROM Prestamos p
       JOIN Clientes c ON c.id = p.cliente_id
       LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE c.id = ? AND p.deleted_at IS NULL
       ORDER BY CASE WHEN p.estado = 'Activo' THEN 0 ELSE 1 END, p.fecha_desembolso DESC`,
      [caso.codigo]
    );

    const activo = prestamos.find((p) => p.estado === 'Activo') || prestamos[0];
    if (!activo) continue;

    const tasaN = Number(activo.tasa);
    const plazoTotal = Number(activo.plazo_semanas) || 0;
    const prorroga = Number(activo.semanas_prorroga) || 0;
    const plazoBase = prorroga > 0 && plazoTotal > prorroga ? plazoTotal - prorroga : plazoTotal;
    const monto = money(activo.monto);
    const total = money(activo.total_pagar);
    const tasaImpl = monto > 0 ? money((total / monto - 1) * 100) : null;
    const saldoNube = money(activo.saldo);

    const saldoArch = arch ? money(arch[' saldo_pendiente'] ?? arch.saldo_pendiente) : null;
    const tasaArchRaw = arch ? Number(arch['Tasa Global']) : null;
    const tasaArchPct =
      tasaArchRaw == null || !Number.isFinite(tasaArchRaw)
        ? null
        : tasaArchRaw > 1
          ? money(tasaArchRaw)
          : money(tasaArchRaw * 100);
    const plazoArch = arch ? Number(arch.plazo_semanas) || null : null;
    const montoArch = arch ? money(arch[' monto_desembolsado'] ?? arch.monto_desembolsado) : null;

    const diffSaldo = saldoArch != null ? money(saldoArch - saldoNube) : null;
    const diffTasa =
      tasaArchPct != null ? money(tasaArchPct - money(tasaN * 100)) : null;
    const okSaldo = diffSaldo == null || Math.abs(diffSaldo) <= 1.01;
    const okTasa = diffTasa == null || Math.abs(diffTasa) <= 0.51;

    let estado;
    if (okSaldo && okTasa) {
      estado = 'CALZA_AHORA';
    } else if (caso.fuente_correcta === 'NUBE') {
      estado = 'ARCHIVO_ERRONEO_NUBE_OK';
    } else {
      estado = 'REVISAR';
    }

    resumen.push({
      Estado: estado,
      Fuente_correcta: caso.fuente_correcta,
      Accion: caso.fuente_correcta === 'NUBE' && (!okSaldo || !okTasa)
        ? 'Corregir archivo Excel; NO cambiar nube'
        : okSaldo && okTasa
          ? 'Ninguna (ya calza)'
          : 'Revisar',
      Tipo_original: caso.tipo_original,
      Codigo: caso.codigo,
      Cliente: activo.nombre_completo,
      Cedula: activo.cedula,
      Cobrador_nube: activo.cobrador,
      Estado_prestamo: activo.estado,
      Recibo: activo.numero_recibo_fisico || '',
      Fecha_desembolso_nube: activo.fecha_desembolso,
      Monto_arch: montoArch,
      Monto_nube: monto,
      Saldo_arch: saldoArch,
      Saldo_nube: saldoNube,
      Diff_saldo_arch_menos_nube: diffSaldo,
      Ok_saldo: okSaldo ? 'SI' : 'NO',
      Tasa_global_pct_arch: tasaArchPct,
      Tasa_global_pct_nube: money(tasaN * 100),
      Tasa_implicita_total_pct_nube: tasaImpl,
      Diff_tasa_pp: diffTasa,
      Ok_tasa: okTasa ? 'SI' : 'NO',
      Plazo_semanas_arch: plazoArch,
      Plazo_base_nube: plazoBase,
      Semanas_prorroga_nube: prorroga,
      Plazo_total_nube: plazoTotal,
      Cuota_semanal_nube: money(activo.cuota),
      Total_a_pagar_nube: total,
      Total_pagado_nube: money(activo.total_pagado),
      Dias_arch: arch ? String(arch.dias_cobro || '') : '',
      Dias_nube: etiquetaDias(activo.dias_de_cobro),
      Periodicidad: activo.periodicidad,
      Veredicto: caso.nota_veredicto,
    });

    for (const p of prestamos) {
      const pr = Number(p.semanas_prorroga) || 0;
      const pt = Number(p.plazo_semanas) || 0;
      const pb = pr > 0 && pt > pr ? pt - pr : pt;
      detallePrestamo.push({
        Codigo: p.codigo,
        Cliente: p.nombre_completo,
        Prestamo_id: p.prestamo_id,
        Estado: p.estado,
        Recibo: p.numero_recibo_fisico || '',
        Fecha_desembolso: p.fecha_desembolso,
        Monto: money(p.monto),
        Total_a_pagar: money(p.total_pagar),
        Saldo: money(p.saldo),
        Tasa_global_pct: money(Number(p.tasa) * 100),
        Plazo_base: pb,
        Semanas_prorroga: pr,
        Plazo_total: pt,
        Cuota_semanal: money(p.cuota),
        Dias: etiquetaDias(p.dias_de_cobro),
        Periodicidad: p.periodicidad,
        Total_pagado: money(p.total_pagado),
        Cobrador: p.cobrador,
        Telefono: p.telefono,
        Direccion: p.direccion,
        Es_activo_comparado: p.prestamo_id === activo.prestamo_id ? 'SI' : 'NO',
        Fuente_correcta: caso.fuente_correcta,
      });
    }

    const hist = await query(
      `SELECT semanas_extra, ROUND(saldo_anterior,2) AS saldo_anterior,
              ROUND(nueva_cuota_semanal,2) AS cuota,
              DATE_FORMAT(CONVERT_TZ(fecha_prorroga,'+00:00','-06:00'),'%Y-%m-%d %H:%i') AS fecha,
              comentario
       FROM Historial_Prorrogas
       WHERE prestamo_id = ? AND deleted_at IS NULL
       ORDER BY fecha_prorroga`,
      [activo.prestamo_id]
    );
    for (const h of hist) {
      prorrogas.push({
        Codigo: caso.codigo,
        Cliente: activo.nombre_completo,
        Prestamo_id: activo.prestamo_id,
        Semanas_extra: h.semanas_extra,
        Saldo_anterior: money(h.saldo_anterior),
        Cuota: money(h.cuota),
        Fecha: h.fecha,
        Comentario: h.comentario || '',
      });
    }

    const pagosRows = await query(
      `SELECT
         c.id AS codigo,
         c.nombre_completo,
         p.id AS prestamo_id,
         p.estado,
         pg.id AS pago_id,
         DATE_FORMAT(CONVERT_TZ(pg.fecha_pago,'+00:00','-06:00'),'%Y-%m-%d') AS fecha,
         DATE_FORMAT(CONVERT_TZ(pg.fecha_pago,'+00:00','-06:00'),'%H:%i') AS hora,
         ROUND(pg.monto_pagado,2) AS monto,
         u.nombre_completo AS cobrador,
         pg.registrado_por_admin
       FROM Pagos pg
       JOIN Prestamos p ON p.id = pg.prestamo_id
       JOIN Clientes c ON c.id = p.cliente_id
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE c.id = ? AND pg.deleted_at IS NULL AND p.deleted_at IS NULL
       ORDER BY pg.fecha_pago ASC`,
      [caso.codigo]
    );

    const porPrestamoAcum = new Map();
    for (const pg of pagosRows) {
      const prev = porPrestamoAcum.get(pg.prestamo_id) || 0;
      const next = money(prev + Number(pg.monto));
      porPrestamoAcum.set(pg.prestamo_id, next);

      pagos.push({
        Codigo: pg.codigo,
        Cliente: pg.nombre_completo,
        Prestamo_id: pg.prestamo_id,
        Estado_prestamo: pg.estado,
        Fecha_pago: pg.fecha,
        Hora: pg.hora,
        Monto_pago: money(pg.monto),
        Acumulado_en_prestamo: next,
        Cobrador: pg.cobrador || '',
        Admin: pg.registrado_por_admin ? 'SI' : 'NO',
        Pago_id: pg.pago_id,
        Fuente_correcta: caso.fuente_correcta,
      });
      cuotasFechas.push({
        Codigo: pg.codigo,
        Cliente: pg.nombre_completo,
        Prestamo: pg.estado,
        Fecha: pg.fecha,
        Cuota_pagada: money(pg.monto),
        Acumulado: next,
        Cobrador: pg.cobrador || '',
      });
    }
  }

  const ladoALado = resumen.map((r) => ({
    Estado: r.Estado,
    Fuente_correcta: r.Fuente_correcta,
    Accion: r.Accion,
    Codigo: r.Codigo,
    Cliente: r.Cliente,
    'Archivo · Monto': r.Monto_arch,
    'Nube · Monto': r.Monto_nube,
    'Archivo · Saldo': r.Saldo_arch,
    'Nube · Saldo': r.Saldo_nube,
    'Diff saldo (arch-nube)': r.Diff_saldo_arch_menos_nube,
    'Ok saldo': r.Ok_saldo,
    'Archivo · Tasa %': r.Tasa_global_pct_arch,
    'Nube · Tasa %': r.Tasa_global_pct_nube,
    'Diff tasa pp': r.Diff_tasa_pp,
    'Ok tasa': r.Ok_tasa,
    'Archivo · Plazo sem': r.Plazo_semanas_arch,
    'Nube · Base': r.Plazo_base_nube,
    'Nube · Prórroga': r.Semanas_prorroga_nube,
    'Nube · Total plazo': r.Plazo_total_nube,
    'Nube · Cuota': r.Cuota_semanal_nube,
    'Nube · Total pagar': r.Total_a_pagar_nube,
    'Nube · Pagado': r.Total_pagado_nube,
    'Archivo · Días': r.Dias_arch,
    'Nube · Días': r.Dias_nube,
    Veredicto: r.Veredicto,
  }));

  // Valores que debería tener el archivo si se corrige
  const correccionArchivo = resumen
    .filter((r) => r.Estado === 'ARCHIVO_ERRONEO_NUBE_OK')
    .map((r) => ({
      Codigo: r.Codigo,
      Cliente: r.Cliente,
      Campo: 'Ver hoja',
      Valor_incorrecto_archivo_saldo: r.Saldo_arch,
      Valor_correcto_nube_saldo: r.Saldo_nube,
      Valor_incorrecto_archivo_tasa_pct: r.Tasa_global_pct_arch,
      Valor_correcto_nube_tasa_pct: r.Tasa_global_pct_nube,
      Valor_incorrecto_archivo_plazo: r.Plazo_semanas_arch,
      Valor_correcto_nube_plazo_total: r.Plazo_total_nube,
      Plazo_base_nube: r.Plazo_base_nube,
      Prorroga_nube: r.Semanas_prorroga_nube,
      Accion: 'Actualizar fila en Saldos 19082026.xlsx con valores de la nube',
    }));

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(instrucciones), 'Instrucciones');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(ladoALado), 'Resumen_descuadres');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(
      correccionArchivo.length
        ? correccionArchivo
        : [{ info: 'Ningún archivo pendiente (todos calzan o resueltos)' }]
    ),
    'Corregir_en_archivo'
  );
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detallePrestamo), 'Prestamos_nube');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(prorrogas.length ? prorrogas : [{ info: 'Sin prórrogas' }]),
    'Prorrogas'
  );
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(cuotasFechas), 'Cuotas_pagadas_fechas');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(pagos), 'Pagos_detalle');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(resumen), 'Resumen_campos');

  XLSX.writeFile(outWb, OUT);
  console.log(
    JSON.stringify(
      {
        out: OUT,
        por_estado: resumen.reduce((acc, r) => {
          acc[r.Estado] = (acc[r.Estado] || 0) + 1;
          return acc;
        }, {}),
        resumen: resumen.map((r) => ({
          codigo: r.Codigo,
          estado: r.Estado,
          saldo_arch: r.Saldo_arch,
          saldo_nube: r.Saldo_nube,
          tasa_arch: r.Tasa_global_pct_arch,
          tasa_nube: r.Tasa_global_pct_nube,
        })),
        pagos: pagos.length,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
