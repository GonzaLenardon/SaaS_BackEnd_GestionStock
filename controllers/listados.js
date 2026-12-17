const {
  Ventas,
  DetalleVentas,
  Compra,
  TipoVenta,
  Cambio,
  DetalleCambio,
  Productos,
} = require('../models');
const { fn, col, where: sqWhere, Op } = require('sequelize');
const sequelize = require('../db/conection');
const { calcularDiferencia } = require('../utils/diferenciasCambio');
const {
  leerConfigClasificacion,
  PUBLICOS,
  SIN_CLASIFICAR,
  SIN_RUBRO,
  publicoReporte,
} = require('../utils/clasificacion');
const { esFechaISO } = require('../utils/fechaHelper');

/** Redondea un importe a 2 decimales (pesos). */
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Suma exacta de los totales de venta.
 *
 * `ventas.total` es FLOAT (4 bytes): al sumarlo en DOUBLE el resultado se va
 * de los centavos (42.055.528,95 -> 42.055.528,9569). Como lo que ve el
 * usuario es el importe de cada venta con 2 decimales, se convierte cada
 * valor a DECIMAL(20,2) antes de sumar: el resultado coincide al centavo con
 * la suma que se hacia antes en JS.
 */
const sumaTotales = () => fn('SUM', sequelize.literal('CAST(`ventas`.`total` AS DECIMAL(20,2))'));

const resumenVentas = async (req, res) => {
  try {
    const id_sucursal = req.params.sucursal;

    if (req.user.rol === 'empleado' && String(id_sucursal) !== String(req.user.id_sucursal)) {
      return res.status(403).json({ error: 'No tenés acceso a esa sucursal' });
    }

    const { desde, hasta } = req.body;

    const desdeFecha = new Date(desde + 'T00:00:00');
    const hastaFecha = new Date(hasta + 'T23:59:59');

    const whereClause = {
      [Op.and]: [
        { fecha: { [Op.between]: [desdeFecha, hastaFecha] } },
        { id_sucursal: id_sucursal },
      ],
    };

    if (req.user.rol !== 'superadmin') {
      whereClause.id_cliente = req.id_cliente;
    }

    const resultados = await Ventas.findAll({
      attributes: [
        'id_tipo_venta',
        'id_sucursal',
        [sumaTotales(), 'suma_total'],
        [fn('COUNT', col('id_venta')), 'transacciones'],
      ],
      include: [
        {
          model: TipoVenta,
          as: 'tipoVenta',
          attributes: ['tipoVenta', 'color'],
        },
      ],
      where: whereClause,
      group: ['id_tipo_venta', 'tipoVenta.id_tipo', 'id_sucursal'],
      order: ['id_tipo_venta'],
    });

    const data = resultados.map((r) => ({
      id_tipo_venta: r.get('id_tipo_venta'),
      tipo_venta: r.tipoVenta?.tipoVenta || '',
      color: r.tipoVenta?.color || '#FF6B9D',
      transacciones: parseInt(r.get('transacciones')),
      suma_total: parseFloat(r.get('suma_total')),
    }));

    return res.status(200).json(data);
  } catch (error) {
    console.error('Error en resumenVentas:', error);
    return res.status(500).json({ error: error.message });
  }
};

const ventasPorSucursales = async (req, res) => {
  try {
    const { desde, hasta } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    const desdeFecha = new Date(desde + 'T00:00:00');
    const hastaFecha = new Date(hasta + 'T23:59:59');

    const whereClause = {
      fecha: {
        [Op.between]: [desdeFecha, hastaFecha],
      },
    };

    if (req.user.rol === 'empleado') {
      whereClause.id_sucursal = req.user.id_sucursal;
    } else if (req.user.rol !== 'superadmin') {
      whereClause.id_cliente = req.id_cliente;
    }

    const ventas = await Ventas.findAll({
      // El resumen se calcula en SQL: traer cada venta y sumarla en JS
      // multiplicaba por el tamaño del rango (con miles de ventas en el
      // rango tardaba cientos de ms solo en el agregado).
      attributes: [
        'id_sucursal',
        'id_tipo_venta',
        [sumaTotales(), 'suma_total'],
        [fn('COUNT', col('id_venta')), 'transacciones'],
      ],
      include: [
        {
          model: TipoVenta,
          as: 'tipoVenta',
          attributes: ['tipoVenta', 'id_tipo', 'color'],
        },
      ],
      where: whereClause,
      group: ['id_sucursal', 'id_tipo_venta', 'tipoVenta.id_tipo'],
      order: ['id_sucursal', 'id_tipo_venta'],
    });

    const resumenPorSucursal = {};

    for (const venta of ventas) {
      const idSucursal = venta.id_sucursal;
      const tipoVentaNombre = venta.tipoVenta?.tipoVenta?.replace(/\s/g, '_') || 'otro';

      if (!resumenPorSucursal[idSucursal]) {
        resumenPorSucursal[idSucursal] = {};
      }

      // Dos tipos de venta con el mismo nombre normalizado se suman en la
      // misma clave (mismo criterio que el agrupado en JS).
      const existente = resumenPorSucursal[idSucursal][tipoVentaNombre];
      const total = Number(venta.get('suma_total')) || 0;
      const transacciones = parseInt(venta.get('transacciones'), 10) || 0;

      if (existente) {
        existente.total += total;
        existente.transacciones += transacciones;
      } else {
        resumenPorSucursal[idSucursal][tipoVentaNombre] = {
          id_tipo_venta: venta.tipoVenta?.id_tipo ?? venta.id_tipo_venta,
          tipo_venta: tipoVentaNombre,
          color: venta.tipoVenta?.color || '#FF6B9D',
          total,
          transacciones,
        };
      }
    }

    const resultadoFinal = Object.entries(resumenPorSucursal).map(
      ([id_sucursal, ventasPorTipo]) => ({
        id_sucursal: Number(id_sucursal),
        ventas: ventasPorTipo,
      }),
    );

    return res.status(200).json(resultadoFinal);
  } catch (error) {
    console.error('Error en ventasPorSucursales:', error);
    return res.status(500).json({ error: error.message });
  }
};

const resumenVentasDesdeHasta = async (req, res) => {
  try {
    const { desde, hasta } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    const desdeFecha = new Date(desde + 'T00:00:00');
    const hastaFecha = new Date(hasta + 'T23:59:59');

    const whereClause = {
      fecha: {
        [Op.between]: [desdeFecha, hastaFecha],
      },
    };

    if (req.user.rol === 'empleado') {
      whereClause.id_sucursal = req.user.id_sucursal;
    } else if (req.user.rol !== 'superadmin') {
      whereClause.id_cliente = req.id_cliente;
    }

    const ventas = await Ventas.findAll({
      // Resumen calculado en SQL (GROUP BY) en vez de traer cada venta y
      // sumarla en JS.
      attributes: [
        'id_tipo_venta',
        [sumaTotales(), 'suma_total'],
        [fn('COUNT', col('id_venta')), 'transacciones'],
      ],
      include: [
        {
          model: TipoVenta,
          as: 'tipoVenta',
          attributes: ['tipoVenta', 'id_tipo', 'color'],
        },
      ],
      where: whereClause,
      group: ['id_tipo_venta', 'tipoVenta.id_tipo'],
      order: ['id_tipo_venta'],
    });

    const data = ventas.map((venta) => ({
      id_tipo_venta: venta.id_tipo_venta,
      tipo_venta: venta.tipoVenta?.tipoVenta || 'Sin nombre',
      color: venta.tipoVenta?.color || '#FF6B9D',
      transacciones: parseInt(venta.get('transacciones'), 10) || 0,
      suma_total: parseFloat(Number(venta.get('suma_total') || 0).toFixed(2)),
    }));

    return res.status(200).json(data);
  } catch (error) {
    console.error('Error en resumenVentasDesdeHasta:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Desglose de ventas por CLASIFICACION de producto (publico + rubro).
 *
 * Concepto separado del total de ventas, que no se toca:
 *   - ventas:            lineas de venta con producto (brutas, como el total)
 *   - devoluciones:      lo devuelto en los cambios del rango
 *   - entregas:          lo entregado en los cambios del rango
 *   - diferencia_cobrada: la venta de diferencia de un cambio (sin seccion)
 *
 * Las clasificaciones vienen de un snapshot guardado en cada linea al
 * momento de vender / cambiar: reclasificar un producto hoy no reescribe el
 * historial. Las lineas viejas quedan "Sin clasificar" / "Sin rubro".
 *
 * Responde por sucursal y tambien el total agregado, para que el Dashboard,
 * el resumen de ventas y el comparativo por sucursales consuman el mismo
 * endpoint.
 *
 * Cada bloque trae ademas `por_publico_rubro` (cruce de ambos ejes con la
 * misma forma de las filas de por_publico + el campo `rubro`): es lo que usa
 * el Dashboard para los totales y rubros de Hombre / Mujer.
 */
const clasificacionVentas = async (req, res) => {
  try {
    const { desde, hasta, id_sucursal } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    // Sin tenant no hay clasificacion (el superadmin sin cliente no tiene
    // configuracion propia): se responde apagado y la UI no muestra nada.
    const idCliente = req.id_cliente || req.body.id_cliente || null;
    if (!idCliente) {
      return res.status(200).json({ activo: false, sucursales: [], total: null });
    }

    const { activo } = await leerConfigClasificacion(idCliente);
    if (!activo) {
      return res.status(200).json({ activo: false, sucursales: [], total: null });
    }

    const desdeFecha = new Date(desde + 'T00:00:00');
    const hastaFecha = new Date(hasta + 'T23:59:59');

    // Sucursal pedida. El empleado solo puede ver la suya.
    let filtroSucursal =
      id_sucursal !== undefined && id_sucursal !== null && id_sucursal !== ''
        ? Number(id_sucursal)
        : null;

    if (req.user.rol === 'empleado') {
      const propia = Number(req.user.id_sucursal);
      if (filtroSucursal !== null && filtroSucursal !== propia) {
        return res.status(403).json({ error: 'No tenés acceso a esa sucursal' });
      }
      filtroSucursal = propia;
    }

    // ---------------------------------------------------------------
    // Acumuladores: uno por sucursal + el total
    // ---------------------------------------------------------------
    const nuevoBloque = () => ({
      ventas: 0,
      devoluciones: 0,
      entregas: 0,
      diferencia_cobrada: 0,
      por_publico: new Map(),
      por_rubro: new Map(),
      // Cruce publico x rubro: alimenta los totales por sexo del Dashboard
      // (total y rubros de Hombre/Mujer). Misma regla de acumulacion que los
      // otros dos mapas; la clave compuesta evita un tercer anidado.
      por_publico_rubro: new Map(),
    });

    const bloques = new Map();
    const bloqueTotal = nuevoBloque();

    const bloqueDe = (idSucursal) => {
      const clave = Number(idSucursal);
      if (!bloques.has(clave)) bloques.set(clave, nuevoBloque());
      return bloques.get(clave);
    };

    /** Aplica el acumulado a la sucursal y al total a la vez. */
    const aplicar = (idSucursal, fn) => {
      fn(bloqueDe(idSucursal));
      fn(bloqueTotal);
    };

    const acumular = (mapa, clave, campo, monto) => {
      const actual =
        mapa.get(clave) || { clave, ventas: 0, devoluciones: 0, entregas: 0 };
      actual[campo] += monto;
      mapa.set(clave, actual);
    };

    /** Acumula en el cruce publico x rubro (fila { publico, rubro, ... }). */
    const acumularCruce = (bloque, publico, rubro, campo, monto) => {
      const clavePublico = publicoReporte(publico);
      const claveRubro = rubro || SIN_RUBRO;
      const clave = `${clavePublico}||${claveRubro}`;
      const actual =
        bloque.por_publico_rubro.get(clave) || {
          publico: clavePublico,
          rubro: claveRubro,
          ventas: 0,
          devoluciones: 0,
          entregas: 0,
        };
      actual[campo] += monto;
      bloque.por_publico_rubro.set(clave, actual);
    };

    // ---------------------------------------------------------------
    // 1) Lineas de venta (incluye las revertidas: el total historico de
    //    la venta no cambia cuando hay devoluciones).
    //    NO incluye `es_cambio`: son las filas que el flujo viejo de cambios
    //    cargaba en la venta de diferencia para descontar stock. Ese valor
    //    no forma parte de `venta.total` (la venta de diferencia solo tiene
    //    la linea "Diferencia por cambio") y esas entregas ya se cuentan en
    //    DetalleCambio, abajo.
    // ---------------------------------------------------------------
    const whereLineas = { id_cliente: idCliente, es_cambio: false };
    if (filtroSucursal !== null) whereLineas.id_sucursal = filtroSucursal;

    const lineas = await DetalleVentas.findAll({
      attributes: ['id_producto', 'publico', 'rubro', 'total', 'id_sucursal'],
      include: [
        {
          model: Ventas,
          as: 'venta',
          attributes: [],
          required: true,
          where: { fecha: { [Op.between]: [desdeFecha, hastaFecha] } },
        },
      ],
      where: whereLineas,
    });

    for (const linea of lineas) {
      const monto = Number(linea.total) || 0;

      aplicar(linea.id_sucursal, (bloque) => {
        // La diferencia a cobrar de un cambio es una venta monetaria sin
        // producto: se informa aparte y no se asigna a ninguna seccion.
        if (linea.id_producto === null || linea.id_producto === undefined) {
          bloque.diferencia_cobrada += monto;
          return;
        }

        bloque.ventas += monto;
        acumular(
          bloque.por_publico,
          publicoReporte(linea.publico),
          'ventas',
          monto,
        );
        acumular(bloque.por_rubro, linea.rubro || SIN_RUBRO, 'ventas', monto);
        acumularCruce(bloque, linea.publico, linea.rubro, 'ventas', monto);
      });
    }

    // ---------------------------------------------------------------
    // 2) Movimientos de los cambios del rango (devoluciones y entregas),
    //    en la sucursal de la venta original
    // ---------------------------------------------------------------
    const cambios = await Cambio.findAll({
      attributes: ['id_cambio'],
      where: {
        id_cliente: idCliente,
        fecha: { [Op.between]: [desdeFecha, hastaFecha] },
      },
      include: [
        {
          model: DetalleCambio,
          as: 'cambiodetalles',
          attributes: ['producto_id', 'cantidad', 'precio_unitario', 'tipo', 'publico', 'rubro'],
        },
        {
          model: Ventas,
          as: 'ventaOriginal',
          attributes: ['id_sucursal'],
          required: true,
        },
      ],
    });

    for (const cambio of cambios) {
      const idSucursal = cambio.ventaOriginal?.id_sucursal;
      if (idSucursal === null || idSucursal === undefined) continue;
      if (filtroSucursal !== null && Number(idSucursal) !== filtroSucursal) {
        continue;
      }

      for (const detalle of cambio.cambiodetalles || []) {
        const monto =
          (Number(detalle.precio_unitario) || 0) * (Number(detalle.cantidad) || 0);

        if (detalle.tipo === 'devuelve') {
          aplicar(idSucursal, (bloque) => {
            bloque.devoluciones += monto;
            acumular(
              bloque.por_publico,
              publicoReporte(detalle.publico),
              'devoluciones',
              monto,
            );
            acumular(
              bloque.por_rubro,
              detalle.rubro || SIN_RUBRO,
              'devoluciones',
              monto,
            );
            acumularCruce(
              bloque,
              detalle.publico,
              detalle.rubro,
              'devoluciones',
              monto,
            );
          });
        } else if (detalle.tipo === 'recibe') {
          aplicar(idSucursal, (bloque) => {
            bloque.entregas += monto;
            acumular(
              bloque.por_publico,
              publicoReporte(detalle.publico),
              'entregas',
              monto,
            );
            acumular(
              bloque.por_rubro,
              detalle.rubro || SIN_RUBRO,
              'entregas',
              monto,
            );
            acumularCruce(
              bloque,
              detalle.publico,
              detalle.rubro,
              'entregas',
              monto,
            );
          });
        }
      }
    }

    // ---------------------------------------------------------------
    // 3) Salida
    // ---------------------------------------------------------------
    const ordenarPublico = (filas) => {
      const orden = [...PUBLICOS, SIN_CLASIFICAR];
      return filas.sort((a, b) => {
        const ia = orden.indexOf(a.clave);
        const ib = orden.indexOf(b.clave);
        const va = ia === -1 ? orden.length : ia;
        const vb = ib === -1 ? orden.length : ib;
        return va !== vb ? va - vb : a.clave.localeCompare(b.clave, 'es');
      });
    };

    const ordenarRubro = (filas) =>
      filas.sort((a, b) => {
        if (a.clave === SIN_RUBRO) return b.clave === SIN_RUBRO ? 0 : 1;
        if (b.clave === SIN_RUBRO) return -1;
        return a.clave.localeCompare(b.clave, 'es');
      });

    // Cruce: primero por publico (mismo orden que por_publico) y, dentro de
    // cada uno, por rubro con "Sin rubro" al final.
    const ordenarCruce = (filas) => {
      const orden = [...PUBLICOS, SIN_CLASIFICAR];
      return filas.sort((a, b) => {
        const ia = orden.indexOf(a.publico);
        const ib = orden.indexOf(b.publico);
        const va = ia === -1 ? orden.length : ia;
        const vb = ib === -1 ? orden.length : ib;
        if (va !== vb) return va - vb;
        if (a.rubro === SIN_RUBRO) return b.rubro === SIN_RUBRO ? 0 : 1;
        if (b.rubro === SIN_RUBRO) return -1;
        return a.rubro.localeCompare(b.rubro, 'es');
      });
    };

    const redondearFilas = (filas) =>
      filas.map((f) => ({
        ...f,
        ventas: round2(f.ventas),
        devoluciones: round2(f.devoluciones),
        entregas: round2(f.entregas),
      }));

    const armarBloque = (bloque) => ({
      ventas: round2(bloque.ventas),
      devoluciones: round2(bloque.devoluciones),
      entregas: round2(bloque.entregas),
      diferencia_cobrada: round2(bloque.diferencia_cobrada),
      por_publico: redondearFilas(ordenarPublico([...bloque.por_publico.values()])),
      por_rubro: redondearFilas(ordenarRubro([...bloque.por_rubro.values()])),
      por_publico_rubro: redondearFilas(
        ordenarCruce([...bloque.por_publico_rubro.values()]),
      ),
    });

    const sucursales = [...bloques.entries()]
      .map(([idSucursal, bloque]) => ({
        id_sucursal: idSucursal,
        ...armarBloque(bloque),
      }))
      .sort((a, b) => a.id_sucursal - b.id_sucursal);

    return res.status(200).json({
      activo: true,
      sucursales,
      total: armarBloque(bloqueTotal),
    });
  } catch (error) {
    console.error('Error en clasificacionVentas:', error);
    return res.status(500).json({ error: error.message });
  }
};

const capitalStock = async (req, res) => {
  try {
    const idCliente = req.user.rol === 'superadmin' ? (req.body.id_cliente || null) : req.id_cliente;

    if (!idCliente && req.user.rol !== 'superadmin') {
      return res.status(400).json({ error: 'Falta id_cliente' });
    }

    const whereCliente = idCliente ? 'AND su.id_cliente = :idCliente' : '';

    const detalles = await sequelize.query(`
      SELECT
        ss.id_sucursal,
        su.nombre AS sucursal,
        p.id_producto,
        p.nombre,
        p.marca,
        p.codigo,
        SUM(ss.stock) AS stock,
        ROUND(SUM(ss.stock * p.costo), 2) AS capital
      FROM stock_sucursal ss
        INNER JOIN detallecompras dc ON ss.id_detalle_compra = dc.id_detalle
        INNER JOIN productos p ON dc.producto_id = p.id_producto
        INNER JOIN sucursales su ON ss.id_sucursal = su.id_sucursal
      WHERE ss.stock > 0
        AND p.activo = 1
        ${whereCliente}
      GROUP BY ss.id_sucursal, p.id_producto
      ORDER BY su.nombre, capital DESC
    `, {
      replacements: { idCliente },
      type: sequelize.QueryTypes.SELECT,
    });

    const resumenPorSucursal = {};
    let totalProductosConStock = 0;
    let totalCapital = 0;

    for (const row of detalles) {
      if (!resumenPorSucursal[row.id_sucursal]) {
        resumenPorSucursal[row.id_sucursal] = {
          id_sucursal: row.id_sucursal,
          sucursal: row.sucursal,
          productos: [],
          totalProductos: 0,
          totalCapital: 0,
        };
      }
      resumenPorSucursal[row.id_sucursal].productos.push({
        id_producto: row.id_producto,
        nombre: row.nombre,
        marca: row.marca,
        codigo: row.codigo,
        stock: parseInt(row.stock),
        capital: parseFloat(row.capital),
      });
      resumenPorSucursal[row.id_sucursal].totalProductos += 1;
      resumenPorSucursal[row.id_sucursal].totalCapital += parseFloat(row.capital);
      totalProductosConStock += 1;
      totalCapital += parseFloat(row.capital);
    }

    return res.status(200).json({
      sucursales: Object.values(resumenPorSucursal),
      totalProductosConStock,
      totalCapital: parseFloat(totalCapital.toFixed(2)),
    });
  } catch (error) {
    console.error('Error en capitalStock:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Ajustes por cambios — el concepto separado de las ventas.
 *
 * Cuando el cliente devuelve mas de lo que se lleva, la diferencia queda a
 * favor del comercio: NO es una venta ni un cobro, asi que no va en los
 * totales de ventas por tipo de venta. Se informa aparte, con su monto y la
 * cantidad de cambios, y tambien por sucursal.
 */
const resumenAjustesCambios = async (req, res) => {
  try {
    const { desde, hasta, id_sucursal } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    const desdeFecha = new Date(`${desde}T00:00:00`);
    const hastaFecha = new Date(`${hasta}T23:59:59`);

    const whereCambio = {
      fecha: { [Op.between]: [desdeFecha, hastaFecha] },
    };

    if (req.user.rol !== 'superadmin') {
      whereCambio.id_cliente = req.id_cliente;
    }

    const cambios = await Cambio.findAll({
      where: whereCambio,
      attributes: ['id_cambio', 'fecha', 'id_venta_original'],
      include: [
        {
          model: DetalleCambio,
          as: 'cambiodetalles',
          attributes: ['producto_id', 'cantidad', 'precio_unitario', 'tipo'],
        },
        {
          model: Ventas,
          as: 'ventaOriginal',
          attributes: ['id_venta', 'id_sucursal'],
          required: true,
        },
      ],
      order: [['fecha', 'ASC']],
    });

    let montoTotal = 0;
    let cantidadCambios = 0;
    const porSucursal = new Map();

    for (const cambio of cambios) {
      const { diferenciaFavorComercio } = calcularDiferencia([cambio]);

      if (diferenciaFavorComercio <= 0) continue;

      cantidadCambios += 1;
      montoTotal += diferenciaFavorComercio;

      const idSucursal = cambio.ventaOriginal?.id_sucursal ?? null;

      if (idSucursal != null) {
        const actual = porSucursal.get(idSucursal) || {
          id_sucursal: idSucursal,
          monto: 0,
          cantidad: 0,
        };
        actual.monto += diferenciaFavorComercio;
        actual.cantidad += 1;
        porSucursal.set(idSucursal, actual);
      }
    }

    // Si se pidio una sucursal puntual, se filtra el resultado.
    const sucursales = Array.from(porSucursal.values()).filter(
      (s) =>
        id_sucursal == null || Number(s.id_sucursal) === Number(id_sucursal),
    );

    const montoFiltrado = sucursales.reduce((s, x) => s + x.monto, 0);
    const cantidadFiltrada = sucursales.reduce((s, x) => s + x.cantidad, 0);

    return res.status(200).json({
      monto_total: parseFloat(montoFiltrado.toFixed(2)),
      cantidad_cambios: cantidadFiltrada,
      monto_todas_sucursales: parseFloat(montoTotal.toFixed(2)),
      cantidad_todas_sucursales: cantidadCambios,
      por_sucursal: sucursales.map((s) => ({
        ...s,
        monto: parseFloat(s.monto.toFixed(2)),
      })),
    });
  } catch (error) {
    console.error('Error en resumenAjustesCambios:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Productos vendidos en un rango + stock actual (listado de reposicion).
 *
 * Por cada producto con ventas o devoluciones en el rango devuelve:
 *   - cantidad_vendida: unidades de lineas de venta (es_cambio = 0)
 *   - cantidad_devuelta: unidades devueltas en los cambios del rango
 *   - cantidad_neta: vendidas - devueltas
 *   - costo_ultima_compra: costo unitario (detallecompras.costo) de la compra
 *     mas reciente del producto con fecha <= hasta (la vigente al cierre del
 *     rango)
 *   - costo_vendido: cantidad_neta * costo_ultima_compra (null si no hay costo)
 *   - stock_total y stock_por_sucursal: stock actual del producto
 *
 * Body: { desde, hasta, id_sucursal? }. El empleado solo ve su sucursal; con
 * sucursal se filtran ventas, devoluciones (sucursal de la venta original) y
 * stock de esa sucursal.
 */
const productosVendidos = async (req, res) => {
  try {
    const { desde, hasta, id_sucursal } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    if (!esFechaISO(desde) || !esFechaISO(hasta)) {
      return res.status(400).json({ error: 'Las fechas deben tener el formato YYYY-MM-DD' });
    }

    if (desde > hasta) {
      return res.status(400).json({ error: 'La fecha desde no puede ser posterior a la fecha hasta' });
    }

    const idCliente = req.id_cliente || req.body.id_cliente || null;
    if (!idCliente) {
      return res.status(400).json({ error: 'Falta id_cliente' });
    }

    // Sucursal pedida. El empleado solo puede ver la suya.
    let filtroSucursal =
      id_sucursal !== undefined && id_sucursal !== null && id_sucursal !== ''
        ? Number(id_sucursal)
        : null;

    if (req.user.rol === 'empleado') {
      const propia = Number(req.user.id_sucursal);
      if (filtroSucursal !== null && filtroSucursal !== propia) {
        return res.status(403).json({ error: 'No tenés acceso a esa sucursal' });
      }
      filtroSucursal = propia;
    }

    // ventas.fecha / compras.fecha se guardan en UTC sin offset: los limites
    // van como texto en el mismo formato (evita conversiones de zona).
    const desdeFecha = `${desde} 00:00:00`;
    const hastaFecha = `${hasta} 23:59:59`;

    const replacements = { idCliente, desde: desdeFecha, hasta: hastaFecha };
    const filtroSucursalVenta = filtroSucursal !== null ? 'AND v.id_sucursal = :idSucursal' : '';
    const filtroSucursalCambio =
      filtroSucursal !== null
        ? 'INNER JOIN ventas vo ON vo.id_venta = c.id_venta_original AND vo.id_sucursal = :idSucursal'
        : '';
    if (filtroSucursal !== null) replacements.idSucursal = filtroSucursal;

    // 1) Unidades vendidas (lineas de venta, no lineas de cambio).
    const vendidas = await sequelize.query(
      `
      SELECT dv.id_producto,
             SUM(dv.cantidad) AS vendidas,
             SUM(CAST(dv.total AS DECIMAL(20,2))) AS monto_vendido,
             MAX(dv.nombreProducto) AS nombre_producto
      FROM ventas v
        INNER JOIN detalleventas dv ON dv.id_venta = v.id_venta
      WHERE v.id_cliente = :idCliente
        AND v.fecha BETWEEN :desde AND :hasta
        AND dv.es_cambio = 0
        AND dv.id_producto IS NOT NULL
        ${filtroSucursalVenta}
      GROUP BY dv.id_producto
      `,
      { replacements, type: sequelize.QueryTypes.SELECT },
    );

    // 2) Unidades devueltas en los cambios del rango (por la venta original
    //    para poder filtrar por sucursal).
    const devueltas = await sequelize.query(
      `
      SELECT dc.producto_id AS id_producto,
             SUM(dc.cantidad) AS devueltas
      FROM cambios c
        INNER JOIN detallecambios dc ON dc.id_cambio = c.id_cambio
        ${filtroSucursalCambio}
      WHERE c.id_cliente = :idCliente
        AND c.fecha BETWEEN :desde AND :hasta
        AND dc.tipo = 'devuelve'
      GROUP BY dc.producto_id
      `,
      { replacements, type: sequelize.QueryTypes.SELECT },
    );

    // Acumulador por producto: solo los que tuvieron movimiento en el rango.
    const porProducto = new Map();
    const asegurar = (idProducto) => {
      if (!porProducto.has(idProducto)) {
        porProducto.set(idProducto, {
          cantidad_vendida: 0,
          cantidad_devuelta: 0,
          monto_vendido: 0,
          nombre_producto: null,
        });
      }
      return porProducto.get(idProducto);
    };

    for (const fila of vendidas) {
      const acc = asegurar(Number(fila.id_producto));
      acc.cantidad_vendida += Number(fila.vendidas) || 0;
      acc.monto_vendido += Number(fila.monto_vendido) || 0;
      acc.nombre_producto = fila.nombre_producto || acc.nombre_producto;
    }

    for (const fila of devueltas) {
      const acc = asegurar(Number(fila.id_producto));
      acc.cantidad_devuelta += Number(fila.devueltas) || 0;
    }

    const ids = [...porProducto.keys()];
    if (ids.length === 0) {
      return res.status(200).json([]);
    }

    // 3) Ficha de los productos (aunque esten inactivos: se vendieron).
    const productos = await Productos.findAll({
      where: { id_producto: ids, id_cliente: idCliente },
      attributes: [
        'id_producto',
        'nombre',
        'codigo',
        'marca',
        'modelo',
        'talle',
        'color',
        'precio_venta',
        'publico',
        'rubro',
      ],
      raw: true,
    });
    const productosPorId = new Map(productos.map((p) => [Number(p.id_producto), p]));

    // 4) Stock actual por producto y sucursal (mismo agregado que productosStock).
    const filtroSucursalStock =
      filtroSucursal !== null ? 'AND ss.id_sucursal = :idSucursal' : '';
    const stockFilas = await sequelize.query(
      `
      SELECT dc.producto_id AS id_producto,
             ss.id_sucursal,
             su.nombre AS nombre_sucursal,
             SUM(ss.stock) AS stock
      FROM stock_sucursal ss
        INNER JOIN detallecompras dc ON dc.id_detalle = ss.id_detalle_compra
        INNER JOIN sucursales su ON su.id_sucursal = ss.id_sucursal
      WHERE dc.producto_id IN (:ids)
        ${filtroSucursalStock}
      GROUP BY dc.producto_id, ss.id_sucursal, su.nombre
      ORDER BY ss.id_sucursal
      `,
      { replacements: { ...replacements, ids }, type: sequelize.QueryTypes.SELECT },
    );
    const stockPorProducto = new Map();
    for (const fila of stockFilas) {
      const idProducto = Number(fila.id_producto);
      if (!stockPorProducto.has(idProducto)) stockPorProducto.set(idProducto, []);
      stockPorProducto.get(idProducto).push({
        id_sucursal: fila.id_sucursal,
        nombre_sucursal: fila.nombre_sucursal,
        stock: Number(fila.stock) || 0,
      });
    }

    // 5) Costo de la ultima compra de cada producto (la mas reciente con
    //    fecha <= hasta). ROW_NUMBER (MariaDB 10.2+), como en la migracion 017.
    const costoFilas = await sequelize.query(
      `
      SELECT t.producto_id AS id_producto, t.costo, t.fecha
      FROM (
        SELECT dc.producto_id,
               dc.costo,
               co.fecha,
               ROW_NUMBER() OVER (
                 PARTITION BY dc.producto_id
                 ORDER BY co.fecha DESC, dc.id_detalle DESC
               ) AS rn
        FROM detallecompras dc
          INNER JOIN compras co ON co.id_compra = dc.compra_id
        WHERE dc.producto_id IN (:ids)
          AND co.fecha <= :hasta
      ) t
      WHERE t.rn = 1
      `,
      { replacements: { ...replacements, ids }, type: sequelize.QueryTypes.SELECT },
    );
    const costoPorProducto = new Map(
      costoFilas.map((f) => [Number(f.id_producto), f]),
    );

    const filas = ids.map((idProducto) => {
      const acc = porProducto.get(idProducto);
      const producto = productosPorId.get(idProducto) || null;
      const stockPorSucursal = stockPorProducto.get(idProducto) || [];
      const compra = costoPorProducto.get(idProducto) || null;
      const costo =
        compra && compra.costo !== null && Number.isFinite(Number(compra.costo))
          ? Number(compra.costo)
          : null;
      const neta = acc.cantidad_vendida - acc.cantidad_devuelta;
      const stockTotal = stockPorSucursal.reduce((sum, s) => sum + (Number(s.stock) || 0), 0);

      return {
        id_producto: idProducto,
        nombre: producto?.nombre ?? acc.nombre_producto ?? `Producto ${idProducto}`,
        codigo: producto?.codigo ?? null,
        marca: producto?.marca ?? null,
        modelo: producto?.modelo ?? null,
        talle: producto?.talle ?? null,
        color: producto?.color ?? null,
        publico: producto?.publico ?? null,
        rubro: producto?.rubro ?? null,
        precio_venta: producto?.precio_venta ?? null,
        cantidad_vendida: acc.cantidad_vendida,
        cantidad_devuelta: acc.cantidad_devuelta,
        cantidad_neta: neta,
        monto_vendido: round2(acc.monto_vendido),
        costo_ultima_compra: costo !== null ? round2(costo) : null,
        fecha_ultima_compra: compra?.fecha ?? null,
        costo_vendido: costo !== null ? round2(neta * costo) : null,
        stock_total: stockTotal,
        stock_por_sucursal: stockPorSucursal,
      };
    });

    // Primero los que mas se vendieron (lo primero a reponer).
    filas.sort(
      (a, b) =>
        b.cantidad_neta - a.cantidad_neta ||
        String(a.nombre).localeCompare(String(b.nombre), 'es'),
    );

    return res.status(200).json(filas);
  } catch (error) {
    console.error('Error en productosVendidos:', error);
    return res.status(500).json({ error: error.message });
  }
};

module.exports = {
  resumenVentas,
  resumenVentasDesdeHasta,
  ventasPorSucursales,
  clasificacionVentas,
  resumenAjustesCambios,
  capitalStock,
  productosVendidos,
};
