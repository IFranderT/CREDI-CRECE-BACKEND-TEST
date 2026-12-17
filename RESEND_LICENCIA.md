# Activación de app con Resend (proyecto ccrece)

## 1. Crear cuenta y API key en Resend

1. Entra en [https://resend.com](https://resend.com) e inicia sesión con **`delveraz14@gmail.com`** (importante para pruebas).
2. **API Keys** → **Create API Key** → nombre `ccrece-vercel` → copia la clave (`re_...`).

> Con el dominio de prueba `onboarding@resend.dev`, Resend **solo envía** al correo con el que te registraste. Por eso `LICENSE_ADMIN_EMAIL` debe ser `delveraz14@gmail.com`.

## 2. Variables en Vercel

Proyecto **ccrece** → **Settings** → **Environment Variables** → agrega:

| Variable | Value |
|----------|--------|
| `RESEND_API_KEY` | `re_xxxxxxxx` (tu API key) |
| `RESEND_FROM` | `Credi Crece <onboarding@resend.dev>` |
| `LICENSE_ADMIN_EMAIL` | `delveraz14@gmail.com` *(ya debería estar)* |
| `LICENSE_SECRET` | `dev_microfina_nica_2026` *(ya debería estar)* |

Marca **Production**, **Preview** y **Development**.

## 3. Redeploy (obligatorio)

**Deployments** → último deploy → **⋯** → **Redeploy**.

Sin redeploy, las variables nuevas no aplican.

## 4. Probar

**Desde la app:** Solicitar código de activación → revisa **delveraz14@gmail.com** (y spam).

**Desde terminal (PowerShell):**

```powershell
curl.exe -X POST "https://ccrece.vercel.app/api/licencia/solicitar" `
  -H "Content-Type: application/json" `
  -d '{\"deviceId\":\"test-12345678\",\"etiqueta\":\"Prueba Resend\"}'
```

Respuesta esperada:

```json
{ "success": true, "message": "Código enviado al administrador." }
```

## 5. Errores frecuentes

| Error | Solución |
|-------|----------|
| `Correo no configurado` | Falta `RESEND_API_KEY` en Vercel → redeploy |
| `Resend (403)` | Cuenta Resend no es `delveraz14@gmail.com` o `RESEND_FROM` incorrecto |
| `Resend (422)` | Con `onboarding@resend.dev` solo puedes enviar a tu propio correo de registro |
| No llega el correo | Revisa spam; confirma redeploy después de guardar variables |

## 6. Producción (opcional, después)

En Resend → **Domains** → verifica tu dominio → cambia en Vercel:

```
RESEND_FROM=Credi Crece <activacion@tudominio.com>
```

## 7. Local (opcional)

En `backend/.env.nuevo`:

```
RESEND_API_KEY=re_...
RESEND_FROM=Credi Crece <onboarding@resend.dev>
LICENSE_ADMIN_EMAIL=delveraz14@gmail.com
```
