/**
 * Ejecuta runAuditoriaIntegridad y resume los 106 hallazgos.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { pool } = require('../config/db');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');

const ROOT = path.join(__dirname, '../../..');

(async () => {
  const data = await runAuditoriaIntegridad();

  const issueTypes = {};
  for (const c of data.saldos_activos.criticos) {
    for (const iss of c.issues) {
      const tipo = iss.split(':')[0];
      issueTypes[tipo] = (issueTypes[tipo] || 0) + 1;
    }
  }

  const resumen = {
    problemas_total: data.problemas_total,
    calificacion: data.calificacion,
    desglose: {
      saldos_activos_criticos: data.saldos_activos.criticos.length,
      saldos_activos_ok: data.saldos_activos.ok,
      saldos_activos_total: data.saldos_activos.total,
      estados_inconsistentes: data.estados_inconsistentes.length,
      pagos_vs_cuotas: data.pagos_vs_cuotas.length,
      pagos_duplicados_dia: data.pagos_duplicados_dia.length,
      rutas_varias: data.rutas.clientes_en_varias_rutas.length,
      cobrador_desalineado: data.rutas.cobrador_desalineado.length,
      multi_activos: data.clientes_multiples_activos.length,
    },
    tipos_issue_en_saldos: issueTypes,
  };

  // Clasificar causa típica: saldo alineado a archivo pero pagos incompletos
  const soloPagos = [];
  const soloCalendario = [];
  const ambos = [];
  const otros = [];
  for (const c of data.saldos_activos.criticos) {
    const hasP = c.issues.some((i) => i.startsWith('Saldo vs pagos'));
    const hasC = c.issues.some((i) => i.startsWith('Saldo vs calendario'));
    const row = {
      nombre: c.nombre,
      cedula: c.cedula,
      saldo: c.saldo,
      total: c.total,
      total_pagos: c.total_pagos,
      esperado_pagos: c.saldo_esperado_pagos,
      diff_pagos: Number((c.saldo - c.saldo_esperado_pagos).toFixed(2)),
      sum_cuotas: c.sum_cuotas,
      esperado_cuotas: c.saldo_esperado_cuotas,
      diff_cuotas: Number((c.saldo - c.saldo_esperado_cuotas).toFixed(2)),
      issues: c.issues.join(' | '),
    };
    if (hasP && hasC) ambos.push(row);
    else if (hasP) soloPagos.push(row);
    else if (hasC) soloCalendario.push(row);
    else otros.push(row);
  }

  const out = path.join(ROOT, 'Auditoria_integridad_hallazgos.xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      ...Object.entries(resumen.desglose).map(([k, v]) => ({ metrica: k, valor: v })),
      { metrica: 'problemas_total', valor: resumen.problemas_total },
      { metrica: 'calificacion', valor: resumen.calificacion },
    ]),
    'Resumen'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ambos.length ? ambos : [{ ok: 1 }]), 'Saldo_pagos_y_cuotas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(soloPagos.length ? soloPagos : [{ ok: 1 }]), 'Solo_vs_pagos');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(soloCalendario.length ? soloCalendario : [{ ok: 1 }]),
    'Solo_vs_calendario'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      data.estados_inconsistentes.length ? data.estados_inconsistentes : [{ ok: 1 }]
    ),
    'Estados'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(data.pagos_vs_cuotas.length ? data.pagos_vs_cuotas : [{ ok: 1 }]),
    'Pagos_vs_cuotas'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      data.pagos_duplicados_dia.length ? data.pagos_duplicados_dia : [{ ok: 1 }]
    ),
    'Pagos_dup_dia'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      data.rutas.clientes_en_varias_rutas.length
        ? data.rutas.clientes_en_varias_rutas
        : [{ ok: 1 }]
    ),
    'Rutas_varias'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      data.rutas.cobrador_desalineado.length ? data.rutas.cobrador_desalineado : [{ ok: 1 }]
    ),
    'Cobrador_desalineado'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      data.clientes_multiples_activos.length ? data.clientes_multiples_activos : [{ ok: 1 }]
    ),
    'Multi_activos'
  );
  XLSX.writeFile(wb, out);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(out)));
  } catch (_) {}

  console.log(
    JSON.stringify(
      {
        ...resumen,
        clasificacion_saldos: {
          ambos_pagos_y_cuotas: ambos.length,
          solo_vs_pagos: soloPagos.length,
          solo_vs_calendario: soloCalendario.length,
          otros: otros.length,
        },
        sample_ambos: ambos.slice(0, 5),
        sample_solo_pagos: soloPagos.slice(0, 5),
        multi_activos: data.clientes_multiples_activos,
        estados_sample: data.estados_inconsistentes.slice(0, 8),
        dup_pagos_sample: data.pagos_duplicados_dia.slice(0, 8),
        out,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
