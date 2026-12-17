# AGENTS.md

## Descripción del proyecto

Api backend en Node.js/Express para un SaaS de Gestion de stock/inventario para tiendas de ropa. Sequelize ORM con **MariaDB / MySQL** (dialect `mysql`).

Multi-tenant: todos los clientes comparten una sola base de datos, aislados por columna `id_cliente` en cada tabla.

## Comandos rápidos

```bash
npm run dev        # Iniciar servidor de desarrollo con nodemon (puerto 5000)
npm start          # Iniciar servidor de producción
npm run migrate    # Migracion 008 (.sql) via scripts/run-migration.js (sin control)
npm run db:migrate # Migraciones 009-020 (.cjs) via sequelize-cli (control en SequelizeMeta)
npm run crear-admin # Crear superadmin (node scripts/crear-admin.js <nombre> <password>)
```

**No hay tests, linter ni typecheck configurados.** El script `"test"` es un placeholder.

## Arquitectura

- **Entrada**: `server.js` - sincroniza la DB con `sequelize.sync()` (sin `alter`) y luego inicia Express
- **Rutas**: `routes/index.js` - un solo router plano, todos los endpoints definidos aquí
- **Controllers**: `controllers/*.js` - lógica de negocio (ventas, compras, productos, usuarios, etc.)
- **Models**: `models/*.js` - modelos Sequelize; `models/index.js` define TODAS las relaciones
- **Conexión DB**: `db/conection.js` - usa `DB_NAME`, `DB_USER`, `DB_PASS`, `DB_HOST`, `DB_PORT` del `.env`
- **Auth**: JWT en cookies HTTP-only; `controllers/authMiddleware.js` protege las rutas
- **Roles**: `requireRole('superadmin', 'admin')` verifica el rol del usuario autenticado
- **Multi-tenant**: `controllers/tenantMiddleware.js` inyecta `id_cliente` en cada request

## Puntos críticos a tener en cuenta

- **`sequelize.sync()` se ejecuta en cada arranque del servidor** (`server.js:59`) **sin `alter`**: solo crea las tablas que faltan, no altera las existentes. Los cambios de esquema van en `migrations/*.cjs` (009-020, con sequelize-cli) o en el `008_*.sql` (runner viejo). En produccion el sync está deshabilitado (`server.js:62`).
- **Las migraciones son independientes** del sync de Sequelize y hay DOS mecanismos:
  - **`npm run db:migrate`** (sequelize-cli): ejecuta `migrations/*.cjs` (009 a 020). Cada archivo lleva el SQL inline en `up()` y queda registrado en la tabla **`SequelizeMeta`** (no se re-ejecutan). La conexion sale de `config/config.js` (lee el mismo `.env` que la app; `dialect: mysql` + `multipleStatements` para el SQL multi-sentencia). sequelize-cli prefiere `config.js` sobre `config.json` — no crear `.json`, se pisarian.
  - **`npm run migrate`** (`scripts/run-migration.js`): ejecuta los `.sql` que queden en la carpeta (hoy solo `008_migrate_amor_data.sql`). **OJO**: no tiene tabla de control, re-ejecuta el archivo en cada corrida; el 008 tiene `UPDATE`/`INSERT` que pueden pisar cambios hechos despues. Antes de correr migraciones sobre produccion, hacer backup.
  - Los archivos `.cjs` deben seguir siendo idempotentes (CREATE TABLE IF NOT EXISTS, INSERT IGNORE / NOT EXISTS); el `CREATE INDEX` de 009 lleva guardia de "duplicate key" en JS.
- **Los modelos deben importarse en `routes/index.js`** para que `sequelize.sync` los registre. El comentario en `server.js:12` explica esto.
- **Todas las relaciones están definidas en `models/index.js`**. Si se agrega un nuevo modelo, registrarlo y sus asociaciones ahí.
- **El middleware de auth usa `req.cookies.Token`** (T mayúscula). El payload del JWT incluye `id`, `nombre`, `rol`, `id_cliente`, `id_sucursal`, `nombre_sucursal`.
- **Roles del sistema**: `superadmin` (gestiona todo el SaaS), `admin` (gestiona su tenant), `empleado` (operador). Usar `requireRole()` en routes/index.js para proteger por rol.
- **Constraint compuesto en usuarios**: `UNIQUE(nombre, id_cliente)` — los nombres de usuario son únicos por cliente, no globalmente.
- **Multi-tenant**: TODOS los controllers DEBEN filtrar por `req.id_cliente` en cada query. Usar `tenantMiddleware` en cada ruta protegida. El superadmin puede operar sin `id_cliente` (cross-tenant).
- **Config unificado**: `GET /config` retorna colores + logo + razon_social (de tabla `clientes`) + settings funcionales (de `cliente_config`). `updateConfig` separa automáticamente ambos orígenes.
- **Login retorna branding**: El endpoint `POST /user/login` incluye campo `cliente` con logo, colores y razon_social del cliente.
- **El origen de CORS** viene de `process.env.URL` - debe coincidir exactamente con la URL del frontend.
- **Manejo de fechas**: Usar `utils/fechaHelper.js` para offset de zona horaria. No hardcodear `3 * 60 * 60 * 1000` en controllers. Los endpoints que reciben un rango `desde`/`hasta` validan con `esFechaISO` (fecha real `YYYY-MM-DD`: rechaza `2026-13-01` y `2026-02-30`), no con una regex sola.
- **Descuento personalizado en ventas** (migración 020): `ventas.porcentaje_descuento_personalizado` es **nullable** (`NULL` = no se personalizó; `0..100` = se aplicó ese % como descuento). Reemplaza al `%` del tipo de venta; `porcentaje_aplicado` guarda el % efectivo y `monto_descuento = total_bruto - total`. Solo `admin`/`superadmin` (un empleado que lo manda recibe 403), solo sobre tipos `tipo_porcentaje = 'descuento'` (en `'interes'` da 400), entre 0 y `descuento_maximo_personalizado` (clave `usar_descuento_personalizado` / `descuento_maximo_personalizado`), y el total final tiene que ser > 0. La lógica está en `utils/descuentoPersonalizado.js` + `controllers/ventas.js` (`registrarVenta`).
- **Clasificación de producto: solo `Hombre` o `Mujer`** (`utils/clasificacion.js`, `PUBLICOS = ['Hombre', 'Mujer']`). `validarPublico` rechaza `Infantil`/`Unisex` (400) en altas y ediciones; los valores históricos que queden en la base se muestran como `Sin clasificar` (`publicoReporte`). `rubro` sigue libre dentro de los rubros del tenant.
- **Listado `POST /listados/productos/vendidos`**: body `{ desde, hasta, id_sucursal? }`. Por producto con ventas (`detalleventas.es_cambio = 0`) o devoluciones (`detallecambios.tipo = 'devuelve'`) en el rango devuelve `cantidad_vendida`, `cantidad_devuelta`, `cantidad_neta`, `monto_vendido`, `costo_ultima_compra` (costo de `detallecompras` de la compra más reciente con `compras.fecha <= hasta`, vía `ROW_NUMBER()`), `costo_vendido` (`neta × costo`, o `null` si no hay costo), `stock_total` y `stock_por_sucursal`. El empleado queda forzado a su sucursal (403 si pide otra); las fechas se comparan como texto plano (`'YYYY-MM-DD 00:00:00'` / `'23:59:59'`) porque `ventas.fecha`/`compras.fecha` se guardan sin offset.
- **Consumo de stock FIFO**: `registrarVenta` consume stock de los lotes más viejos primero (`StockSucursal` ordenado por `DetalleCompra.createdAt ASC`).
- **Productos.jsx**: Las columnas de sucursal son dinámicas (no hardcodeadas). Se extraen de `stock_por_sucursal` y se renderizan por `id_sucursal`.
- **El rollback está restringido** al cambio ID 120 únicamente (`routes/index.js:176`).
- **Superadmin rutas**: `/clientes` y `/superadmin/usuarios` usan solo `authMiddleware + requireRole('superadmin')` (sin `tenantMiddleware`).
- **Superadmin sin cliente**: `id_cliente` es NULL para superadmins. `tenantMiddleware` hace bypass automático para superadmins.
- **Listados de ventas: nada de N+1**. `POST /ventas/desdehasta` y `POST /ventas/sucursal/:sucursal` arman el listado con `utils/ventasListado.js` (`enriquecerVentas`): **dos consultas masivas** (los cambios del rango y las ventas originales) + dos Maps. **Nunca** hacer una consulta por venta (`Cambio.findOne` / `Ventas.findByPk` por fila): con 3.800 ventas en el rango son 3.800 round trips y el request se pasa del timeout del frontend (10 s) con "error de red". Ese helper también define las columnas que se devuelven (`ATRIBUTOS_PRODUCTO`, `ATRIBUTOS_DETALLE`): traer la ficha completa multiplicaba el payload.
- **Agregados en SQL, no en JS**. Los resumen por tipo de venta (`controllers/listados.js`) usan `GROUP BY`. La suma de `ventas.total` va con `SUM(CAST(total AS DECIMAL(20,2)))`: la columna es `FLOAT` y al sumarla en `DOUBLE` el resultado se va de los centavos.
- **Índices de los listados** (migración 019): `ventas (id_cliente, fecha)`, `ventas (fecha)` (superadmin), `cambios (id_cliente, fecha)`, `cambios (id_venta_diferencia)`, `detalleventas (id_cliente, es_cambio)`. La base es compartida entre tenants: sin índice, un filtro por rango recorre la tabla de ventas de **todos** los clientes.

## Problemas conocidos (no corregir sin confirmar)

- `controllers/tipoGastos.js:19`: Variable `tipoGasto` reasignada con `const`.
- `controllers/proveedor.js:11`: Mensaje de error dice "Usuario ya existente" para proveedores.
- `routes/index.js:66`: Import de `sequelize` no utilizado.
- ~1200 líneas de código comentado en controllers (versiones anteriores).

## Entorno

`.env` debe definir: `DB_NAME`, `DB_USER`, `DB_PASS`, `DB_HOST`, `DB_PORT`, `PORT`, `SECRET`, `NODE_ENV`, `URL`. Para desarrollo local se usa MariaDB en `localhost:3308` con la base `gestiontienda` (user `root`).

## Convenciones de código

- Nombres en español para modelos, rutas, variables y comentarios
- CommonJS (`require`/`module.exports`), no ESM
- Los controllers exportan funciones nombradas; no se usan patrones basados en clases
- Se usan transacciones para operaciones de DB de varios pasos (ventas, cambios, rollback)
- Uso intensivo de `include` de Sequelize para eager loading con aliases
- Hay grandes bloques de código comentado en los controllers (iteraciones anteriores) - no eliminar sin confirmar que son verdaderamente obsoletos
- **Collation de la base**: `utf8mb4_uca1400_ai_ci` → las comparaciones de texto en SQL son insensibles a mayusculas y acentos. Para comparaciones mas finas (espacios, equivalencias) usar `utils/duplicados.js` en JS.
- **Correlativos**: `utils/correlativo.js` usa `SELECT ... FOR UPDATE` dentro de la transaccion. Pasarle siempre la transaccion en curso (`getNextCorrelative(id_cliente, entity, t)`) para que el lock valga.
- **Numeracion visible por tenant**: `utils/numeracion.js` decide que numero muestra cada tienda segun la clave `numeracion_por_correlativo` de `cliente_config`. Con `'true'` la tienda ve su correlativo propio (1, 2, 3...); con `'false'` ve el id interno, como antes. El backend resuelve el numero y lo devuelve en el campo **`nro`** de cada registro: **el frontend usa `nro` y nunca lo calcula** (`correlativo ?? id` por su cuenta produce colisiones en las tiendas con datos historicos). El codigo de barras usa el correlativo como prefijo en las tiendas con numeracion propia (`0001`, `0002`...) y el `id_producto` en las demas; al editar un producto el prefijo no cambia, solo las letras, y el codigo anterior queda como alias en `producto_codigos`. Para pasar los codigos de una tienda al prefijo correlativo: `node scripts/regenerar-codigos-correlativo.js <id_cliente>` (idempotente, acepta `--dry-run`).
- **FK de `stock_sucursal.id_detalle_compra`**: es `ON DELETE RESTRICT`. No volver a `SET NULL`: al borrar un lote dejaba filas de stock huerfanas (80.229 unidades en la copia de produccion) que no aparecian en ningun reporte.
- **Aislamiento de tenant**: para validar que un `id_curva`, `producto_id` o `id_sucursal` pertenece al tenant usar `utils/validarTenant.js` (`validarCurvaDelTenant`, `validarProductosDelTenant`, `validarSucursalesDelTenant`, `validarTenantCompra`).

## Workflow de tareas

Al completar cada tarea, agregar una línea al final de `CHANGELOG.md` con formato:
`YYYY-MM-DD - HH:MM - [Descripción breve de lo hecho]`
No pedir confirmación para esto, ejecutarlo automáticamente.
