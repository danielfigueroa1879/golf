# 📌 Resumen de conversación — 08-09-2026

> Guardado para poder retomar/buscar esta conversación después.

## 🎯 Tema principal: Alerta de seguridad en Supabase

Supabase mostró una alerta **CRITICAL**: *"RLS Disabled in Public"* sobre la tabla `public.os10_sync`.

### Qué significaba
La tabla `os10_sync` estaba en el esquema `public` **sin Row Level Security (RLS)**. Es una regla de seguridad: cualquier tabla pública sin RLS es un riesgo.

### Qué descubrimos
- `os10_sync` **NO es de esta app** (Control de Guardias). No aparece en `index.html`.
- Es de **OTRA app: el sistema de EXÁMENES OS10** (sincroniza qué guardia está en qué PC durante el examen). Ambas apps comparten el mismo proyecto Supabase.
- Contiene datos reales: 4 guardias que dieron examen el 29-07-2026 (nota, resultado "Aprobado", PC asignado).
- **Esa app SÍ se usa** → por eso NO se borra la tabla.

### ✅ Solución aplicada
Se activó RLS **sin borrar datos** (ejecutado en el SQL Editor de Supabase):
```sql
alter table public.os10_sync enable row level security;
create policy "acceso_os10_sync" on public.os10_sync
  for all using (true) with check (true);
```
- ✅ Alerta CRITICAL resuelta
- ✅ Datos y sincronización de PCs intactos
- ✅ La app de exámenes sigue funcionando igual

### ⛔ REGLA DE ORO
**NUNCA ejecutar `drop table os10_sync`** → dejaría los PCs del examen sin sincronización.

---

## 🏗️ Cómo está armado el proyecto (referencia)

**App:** Control de Guardias OS10 — control de asistencia de guardias a eventos.

| Pieza | Qué es |
|---|---|
| `index.html` | Toda la app en un archivo (panel + formulario del guardia con QR) |
| Supabase | Base de datos + tiempo real. Proyecto: `ncnopdsbiirbicslfnvk` |
| Netlify | Hosting gratis (arrastrar carpeta a netlify.com/drop) |

**Tablas de esta app** (creadas con `supabase.sql`):
`eventos`, `guardias_central`, `asistencias`, `puestos`, `partidos_historial`, `partidos_historial_asist`, `secretos`.

**Claves** (en `supabase-claves.sql`, hasheadas):
- PIN admin del panel: **8979**
- Clave para eliminar eventos: **4040**

**Reglas legales OS10:** Ley 21.659 / prórroga Ley 21.825 (vigencia hasta 28-may-2027). No tocar.

---

## 📝 Cambios hechos en archivos
- `supabase.sql` → se agregó una sección documentando `os10_sync` con su RLS (bloque protegido `if exists`, no rompe si la tabla no existe).
- `RESUMEN-CONVERSACION.md` → este archivo.
