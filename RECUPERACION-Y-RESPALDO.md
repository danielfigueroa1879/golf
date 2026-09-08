# 🛟 Recuperación y Respaldo — Sistema de Exámenes OS10

> Guía para recuperar TODO si algo se pierde (código, base de datos, o un borrado accidental).
> Última actualización: 08-09-2026 · Versión de la app: **v3.28**

---

## 🧩 De qué se compone el sistema (dónde vive cada cosa)

| Pieza | Dónde vive | Qué es |
|---|---|---|
| **Código (front-end)** | GitHub → Netlify (`examenos10.netlify.app`) | Los archivos de la carpeta `examen/` |
| **Base de datos** | Supabase, proyecto `ixsylxfjuljzjnqkomyw` | Tablas + funciones RPC |
| **Hosting** | Netlify (auto-deploy desde GitHub) | Publica el sitio |

**Archivos del código:**
```
examen/
├── index.html              (página pública de registro)
├── sw.js                   (service worker / caché)
├── pages/admin.html        (panel de control)
├── pages/modificar.html    (editar guardias del día)
├── assets/js/app.js         (TODA la lógica)
├── assets/css/style.css     (estilos)
└── favicon/ , assets/images/
```

---

## 🗄️ Tablas de Supabase (qué guarda cada una)

| Tabla | Qué guarda | ¿Se puede borrar? |
|---|---|---|
| **`os10_sync`** | El estado de TODO: fila del día, PCs, notas, resultados + historial consolidado (`id = 99999999`) | ⛔ **NUNCA** — rompe toda la app |
| **`os10_ticket_assignments`** | Números de ticket emitidos por día | ⛔ Rompe la numeración |
| **`os10_ticket_counters`** | Último número usado por día | ⛔ Rompe la numeración |
| `os10_sync_backup_YYYYMM` | Copia de respaldo de `os10_sync` | ✅ Es un respaldo (sirve para recuperar) |
| `os10_sync_snapshots` | Fotos con fecha (`taken_at`) de `os10_sync` | ✅ Es un respaldo (sirve para recuperar) |

**Estructura de `os10_sync`:** `id int8` (llave), `state jsonb`.
- `id = 20260908` (fecha YYYYMMDD) → estado de ese día: `{ guards:[...], computers:{...}, deleted:[...] }`
- `id = 99999999` → historial consolidado: `{ allGuards:[...] }`

---

## 🔑 Claves y funciones (viven SOLO en Supabase, no en el código)

- **PIN de acceso (equipo):** `8979` → función `verify_admin_pin`
- **Clave maestra (cambios/borrado):** `Examen_2026@` → función `verify_master_pin`

Las funciones RPC que la app necesita:
`next_ticket_number`, `reset_ticket_counter`, `verify_admin_pin`, `verify_master_pin`.
(El SQL para recrearlas está más abajo, en "Recrear las funciones".)

---

## 🚑 Escenarios de desastre y cómo recuperar

### 1) Perdí el código (borré la carpeta / se dañó el repo)
1. El código está en **GitHub**. Clona/descarga el repositorio de nuevo.
2. Sube la carpeta a **Netlify** (o deja que el auto-deploy lo haga).
3. Listo — la base de datos no se toca, todo vuelve a funcionar.

> Si también se perdió GitHub: usa la última copia local de la carpeta `examen/`. Por eso conviene tener siempre una copia en el PC.

### 2) Borré datos de un día por accidente (o hice mal un "Reiniciar Día")
Los guardias suelen seguir en el **historial consolidado** (`id = 99999999`).
1. Ve a Supabase → SQL Editor.
2. Revisa qué hay del día (cambia la fecha):
   ```sql
   SELECT elem->>'orderNum' AS n, elem->>'nombres' AS nombres,
          elem->>'apellidos' AS apellidos, elem->>'rut' AS rut,
          elem->>'status' AS estado, elem->>'score' AS puntaje
   FROM os10_sync, jsonb_array_elements(state->'allGuards') elem
   WHERE id = 99999999
     AND elem->>'date' = '2026-09-08';
   ```
3. Para devolverlos a la fila del día, restaura ese día desde el consolidado
   (ver bloque "Restaurar un día desde el consolidado" abajo).

### 3) Se borró (o corrompió) `os10_sync` completa
Recupera desde los respaldos que ya existen en Supabase:

**Opción A — desde `os10_sync_snapshots` (recomendada, tiene fecha):**
```sql
-- Ver qué snapshots hay
SELECT DISTINCT taken_at FROM os10_sync_snapshots ORDER BY taken_at DESC;

-- Restaurar TODO desde el snapshot más reciente (ajusta la fecha si quieres otro)
INSERT INTO os10_sync (id, state)
SELECT id, state FROM os10_sync_snapshots
WHERE taken_at = (SELECT MAX(taken_at) FROM os10_sync_snapshots)
ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state;
```

**Opción B — desde `os10_sync_backup_YYYYMM`:**
```sql
INSERT INTO os10_sync (id, state)
SELECT id, state FROM os10_sync_backup_202608
ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state;
```

**Opción C — Backups automáticos de Supabase:**
Supabase → Database → **Backups**. En el plan gratuito hay respaldos diarios recientes; se puede restaurar el proyecto a un punto anterior. (Esto revierte TODA la base, úsalo como último recurso.)

### 4) Se perdieron las funciones RPC (los números o los PIN dejan de funcionar)
Recréalas con el SQL de la sección **"Recrear las funciones"**.

---

## 🔧 Restaurar un día desde el consolidado

Cambia `'2026-09-08'` y el id `20260908` por tu fecha:
```sql
INSERT INTO os10_sync (id, state)
VALUES (
  20260908,
  jsonb_build_object(
    'guards',
    (SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
     FROM os10_sync src, jsonb_array_elements(src.state->'allGuards') elem
     WHERE src.id = 99999999 AND elem->>'date' = '2026-09-08'),
    'computers', jsonb_build_object(
      '1', jsonb_build_object('status','Disponible','guardId',null),
      '2', jsonb_build_object('status','Disponible','guardId',null),
      '3', jsonb_build_object('status','Disponible','guardId',null),
      '4', jsonb_build_object('status','Disponible','guardId',null))
  )
)
ON CONFLICT (id) DO UPDATE
SET state = jsonb_set(COALESCE(os10_sync.state,'{}'::jsonb), '{guards}',
  (SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
   FROM os10_sync src, jsonb_array_elements(src.state->'allGuards') elem
   WHERE src.id = 99999999 AND elem->>'date' = '2026-09-08'));
```

---

## 🏗️ Recrear las tablas (si no existieran)

```sql
CREATE TABLE IF NOT EXISTS public.os10_sync (
  id    bigint PRIMARY KEY,
  state jsonb
);
ALTER TABLE public.os10_sync ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acceso_os10_sync" ON public.os10_sync
  FOR ALL USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.os10_ticket_assignments (
  ticket_date date    NOT NULL,
  ticket_num  integer NOT NULL,
  assigned_at timestamptz DEFAULT now(),
  PRIMARY KEY (ticket_date, ticket_num)
);
ALTER TABLE public.os10_ticket_assignments ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.os10_ticket_counters (
  ticket_date date PRIMARY KEY,
  last_num    integer NOT NULL DEFAULT 0,
  updated_at  timestamptz DEFAULT now(),
  fecha       date
);
ALTER TABLE public.os10_ticket_counters ENABLE ROW LEVEL SECURITY;
```

---

## 🔧 Recrear las funciones (RPC)

```sql
-- PIN de acceso del equipo
CREATE OR REPLACE FUNCTION verify_admin_pin(p_pin text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN RETURN p_pin = '8979'; END; $$;

-- Clave maestra para cambios/eliminación
CREATE OR REPLACE FUNCTION verify_master_pin(p_pin text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN RETURN p_pin = 'Examen_2026@'; END; $$;

-- Reinicia la numeración de un día (borra su estado y contadores)
CREATE OR REPLACE FUNCTION reset_ticket_counter(p_date date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_date        date   := COALESCE(p_date, (now() AT TIME ZONE 'America/Santiago')::date);
  v_supabase_id bigint := replace(v_date::text, '-', '')::bigint;
BEGIN
  DELETE FROM public.os10_ticket_counters    WHERE ticket_date = v_date;
  DELETE FROM public.os10_ticket_assignments WHERE ticket_date = v_date;
  DELETE FROM public.os10_sync               WHERE id = v_supabase_id;
END; $$;

-- Entrega el siguiente número de ticket del día (atómico, sin duplicar)
CREATE OR REPLACE FUNCTION next_ticket_number()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_date        date   := (now() AT TIME ZONE 'America/Santiago')::date;
  v_supabase_id bigint := replace(v_date::text, '-', '')::bigint;
  v_used        integer[];
  v_num         integer := 1;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('os10_ticket_' || v_date::text));

  DELETE FROM public.os10_ticket_assignments a
   WHERE a.ticket_date = v_date
     AND ( a.assigned_at < now() - interval '60 seconds'
       OR EXISTS (
         SELECT 1 FROM public.os10_sync s, jsonb_array_elements(s.state->'guards') elem
          WHERE s.id = v_supabase_id AND elem ? 'orderNum'
            AND (elem->>'orderNum') ~ '^[0-9]+$'
            AND (elem->>'orderNum')::integer = a.ticket_num ) );

  WITH used_in_sync AS (
    SELECT (elem->>'orderNum')::integer AS n
      FROM public.os10_sync, jsonb_array_elements(state->'guards') elem
     WHERE id = v_supabase_id AND elem ? 'orderNum'
       AND (elem->>'orderNum') ~ '^[0-9]+$' ),
  used_in_flight AS (
    SELECT ticket_num AS n FROM public.os10_ticket_assignments WHERE ticket_date = v_date )
  SELECT COALESCE(array_agg(n), ARRAY[]::integer[]) INTO v_used
    FROM (SELECT n FROM used_in_sync UNION SELECT n FROM used_in_flight) u;

  v_num := 1;
  WHILE v_num = ANY(v_used) LOOP v_num := v_num + 1; END LOOP;

  INSERT INTO public.os10_ticket_assignments (ticket_date, ticket_num)
  VALUES (v_date, v_num);
  INSERT INTO public.os10_ticket_counters AS c (ticket_date, last_num)
  VALUES (v_date, v_num)
  ON CONFLICT (ticket_date) DO UPDATE
    SET last_num = GREATEST(c.last_num, EXCLUDED.last_num), updated_at = now();

  RETURN v_num;
END; $$;
```

> **Nota:** el proyecto Supabase (URL y clave anónima) está en `assets/js/app.js`, arriba
> (`SUPABASE_URL` y `SUPABASE_ANON_KEY`). La clave anónima es pública por diseño; la
> seguridad la dan RLS y las funciones RPC.

---

## 🔁 Rutina de respaldo recomendada (para dormir tranquilo)

1. **Después de cada jornada de examen**, en el panel admin:
   - Descarga **"Excel del Día"** y **"BD Consolidada (Todos los Días)"**.
   - Guárdalos en una carpeta con la fecha. Es un respaldo legible por humanos de todos los registros.
2. **Una vez por semana**, en Supabase → SQL Editor, crea un snapshot manual:
   ```sql
   INSERT INTO os10_sync_snapshots (taken_at, id, state)
   SELECT now(), id, state FROM os10_sync;
   ```
   (Si la tabla `os10_sync_snapshots` no tiene la columna `taken_at`, avísame y ajustamos.)
3. **Mantén una copia de la carpeta `examen/` en tu PC** (además de GitHub).

---

## ⛔ Reglas de oro

- **NUNCA** `drop table os10_sync` (ni las dos de tickets) → rompe toda la app.
- Para **quitar una alerta de seguridad**, activa **RLS**, no borres la tabla.
- El **PIN de acceso** y la **clave maestra** viven en Supabase (funciones RPC), no en el código.
- Antes de cualquier limpieza en Supabase, **descarga primero el Excel del día**.
