# AlcaldeLiquorBar POS

Sistema Punto de Venta en tiempo real para licorera y bar construido con **Next.js 15 (App Router)**, **Supabase** (PostgreSQL + Auth + Realtime), **IndexedDB** (respaldo offline) y puente local **ESC/POS** en Python para impresión térmica directa y apertura automática de cajón monedero.

## Módulos y Rutas

| Ruta | Descripción | Roles con acceso |
| :--- | :--- | :--- |
| `/login` | Inicio de sesión con correo/contraseña o PIN rápido | Todos |
| `/pos` | Caja POS, lector de códigos, comandas en tiempo real, cobro e impresión | `super_admin`, `admin`, `cajero` |
| `/pedidos` | Toma de pedidos remota en mesas o barra | Todos |
| `/inventario` | Catálogo, combos, compras, mermas y kardex | `super_admin`, `admin` |
| `/caja` | Apertura de turno, gastos y arqueo/cierre de caja | `super_admin`, `admin`, `cajero` |
| `/reportes` | Utilidad bruta, productos más vendidos, stock mínimo y auditoría | `super_admin`, `admin` |
| `/api/users` | Endpoint seguro en servidor para crear empleados | `super_admin`, `admin` |

---

## 1. Base de Datos en Supabase

1. Crea un proyecto en [Supabase](https://supabase.com).
2. Ve a **SQL Editor** y ejecuta el contenido completo de [`supabase/schema.sql`](./supabase/schema.sql).
3. En **Authentication → Users**, crea tu usuario administrador inicial.
4. En **Table Editor → `profiles`**, verifica o actualiza su rol a `super_admin`.

---

## 2. Variables de Entorno

Copia `.env.example` como `.env.local` (y configúralas en **Vercel → Settings → Environment Variables**):

```env
NEXT_PUBLIC_SUPABASE_URL=https://TU_PROYECTO.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=TU_ANON_KEY_PUBLICA
NEXT_PUBLIC_PRINT_AGENT_URL=http://127.0.0.1:5050
SUPABASE_SERVICE_ROLE_KEY=TU_SERVICE_ROLE_KEY_SECRETA
```

---

## 3. Desarrollo Local

```bash
npm install
npm run dev
```

---

## 4. Agente Local de Impresión Térmica ESC/POS

En la PC de la caja (con la impresora conectada por Red LAN o USB):

```bash
pip install flask flask-cors python-escpos
python printer_service.py
```

Si el agente local no está activo en el dispositivo, el sistema utiliza automáticamente `window.print()` con el componente `ThermalReceipt` formateado a 80mm.
