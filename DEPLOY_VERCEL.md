# Desplegar API en Vercel (cuenta **ccrece**)

Producción oficial:

| Recurso | Valor |
|---------|--------|
| GitHub | `https://github.com/ccrece26-cyber/ccrece` |
| Vercel | proyecto **ccrece** |
| URL API | `https://ccrece.vercel.app/api` |
| Health | `https://ccrece.vercel.app/api/health` |

> La cuenta **delveraz** (`api-credi-crece.vercel.app`) es un entorno auxiliar. La app móvil debe apuntar siempre a **ccrece.vercel.app**.

## 1. Subir cambios del backend

En la carpeta del repo **ccrece** (o copie desde este proyecto la carpeta `backend/`):

```bash
git add backend/src/utils/reporteDiarioContable.js
git add backend/src/routes/admin.js
git add backend/src/scripts/diario-contable-dia.js
git commit -m "feat: diario contable de cobros (Nicaragua)"
git push origin main
```

Vercel redespliega automáticamente al hacer push a `main`.

### Archivos nuevos del diario contable

- `backend/src/utils/reporteDiarioContable.js` — lógica del reporte
- `backend/src/routes/admin.js` — caso `diario-cobros` en `getReporte`
- `backend/src/scripts/diario-contable-dia.js` — script consola (opcional)

## 2. Variables de entorno en Vercel

Vercel → cuenta **ccrece** → proyecto **ccrece** → **Settings** → **Environment Variables**.

Copie los mismos valores de su `backend/.env` o `.env.nuevo`:

| Variable | Nota |
|----------|------|
| `DB_HOST` | Host TiDB Cloud |
| `DB_PORT` | `4000` |
| `DB_USER` | Usuario TiDB |
| `DB_PASSWORD` | Contraseña TiDB |
| `DB_NAME` | `microfinanzas_nica` |
| `DB_SSL` | `true` |
| `JWT_SECRET` | Secreto largo |
| `LICENSE_ADMIN_EMAIL` | Correo que recibe códigos de activación |
| `LICENSE_SECRET` | Secreto licencia |
| `RESEND_API_KEY` | Clave Resend (`re_...`) |
| `RESEND_FROM` | Remitente correo |

Marque **Production** (y Preview si aplica). No suba `.env` a GitHub.

Correo de licencia: ver [RESEND_LICENCIA.md](./RESEND_LICENCIA.md).

## 3. Redeploy manual (si hace falta)

**Deployments** → último deploy → **Redeploy** (sin caché si cambió solo código).

## 4. Comprobar diario contable

```text
GET https://ccrece.vercel.app/api/admin/reportes/diario-cobros?desde=2026-07-01&hasta=2026-07-01
```

Debe responder `"success": true` y `"tipo": "DIARIO DE COBROS"`.

Si responde `Reporte desconocido: diario-cobros` → el deploy en **ccrece** aún no tiene el código nuevo.

## 5. App móvil

`app-financiera/app.config.js` apunta a:

`https://ccrece.vercel.app/api`

Tras cambiar el API o la app, publique OTA (`npm run update:prod` en `app-financiera`) o use **Acerca de → Buscar actualización** en el APK.
