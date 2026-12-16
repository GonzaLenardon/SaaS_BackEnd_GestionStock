const {
  Ventas,
  DetalleVentas,
  Productos,
  Usuarios,
  DetalleCompra,
  StockSucursal,
  Cambio,
  DetalleCambio,
  TipoVenta,
  Sucursal,
} = require('../models');
const db = require('../db/conection');
const { fn, col, where, Op } = require('sequelize');
const { getNextCorrelative } = require('../utils/correlativo');
const {
  usaNumeracionCorrelativa,
  numeroVisible,
} = require('../utils/numeracion');
const { calcularDiferencia, round2 } = require('../utils/diferenciasCambio');

const allVentas = async (req, res) => {
  const fecha = fechaActual();

  try {
    const whereClause = {
      [Op.and]: [where(fn('DATE', col('ventas.fecha')), fecha)],
    };

    if (req.user.rol === 'empleado') {
      whereClause.id_sucursal = req.user.id_sucursal;
    } else if (req.user.rol !== 'superadmin') {
      whereClause.id_cliente = req.id_cliente;
    }

    const ventas = await Ventas.findAll({
      include: [
        {
          model: DetalleVentas,
          as: 'detalles',
        },
      ],
      where: whereClause,
    });

    res.status(200).json(ventas);
  } catch (error) {
    console.error('Error al obtener ventas:', error);
    res.status(500).json({ error: 'Error al obtener ventas' });
  }
};

/* Funciona perfecto pero ahora agregamos include Cambios 
const desdeHasta = async (req, res) => {


  try {
    const { desde, hasta } = req.body;

    const desdeFecha = `${desde}T00:00:00.00Z`;
    const hastaFecha = `${hasta}T23:59:59.00Z`;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    console.log('Listado ventas desde:', desdeFecha, 'hasta:', hastaFecha);

    const ventas = await Ventas.findAll({
      include: [
        {
          model: DetalleVentas,
          as: 'detalles',
          include: [
            {
              model: Productos, // 👈
              as: 'producto', // 👈 debe coincidir con el alias definido en la relación
              attributes: ['nombre'], // Traemos solo el nombre
            },
          ],
        },
      ],
      where: {
        fecha: {
          [Op.between]: [desdeFecha, hastaFecha], // 👈 Filtrado entre fechas
        },
      },
    });

    res.status(200).json(ventas);
  } catch (error) {
    console.error('Error al obtener ventas:', error);
    res
      .status(500)
      .json({ error: 'Error al obtener ventas' });
  }
}; */

const desdeHasta = async (req, res) => {
  try {
    const { desde, hasta } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    const desdeFecha = `${desde}T00:00:00.000Z`;
    const hastaFecha = `${hasta}T23:59:59.999Z`;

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

    const porCorrelativo = await usaNumeracionCorrelativa(req.id_cliente);

    const ventas = await Ventas.findAll({
      where: whereClause,
      // El orden sigue al numero que ve el usuario: correlativo propio de la
      // tienda o id interno. En ambos casos el orden es el mismo que por id.
      order: [['id_venta', 'ASC']],
      include: [
        {
          model: DetalleVentas,
          as: 'detalles',
          include: [
            { model: Productos, as: 'producto' /* attributes: ['nombre'] */ },
          ],
        },
        {
          model: Cambio,
          as: 'ventacambio',
          include: [
            {
              model: DetalleCambio,
              as: 'cambiodetalles',
              include: [
                {
                  model: Productos,
                  as: 'detallecambioproducto',
                  attributes: ['nombre'],
                },
              ],
            },
          ],
        },
        { model: Sucursal, as: 'sucursal', attributes: ['nombre'] },
        {
          model: TipoVenta,
          as: 'tipoVenta',
          attributes: ['tipoVenta', 'color'],
        },
      ],
    });

    // Ahora agregamos el campo calculado y detectamos si es una devolución

    const ventasConTotalFinal = await Promise.all(
      ventas.map(async (venta) => {
        // Importes del cambio con la MISMA regla del registro del cambio
        // (SB/utils/diferenciasCambio.js):
        //   - diferenciaACobrar: el cliente paga (hubo venta de diferencia)
        //   - diferenciaFavorComercio: el comercio retiene (ajuste del cambio)
        const {
          totalDevuelto,
          totalRecibido,
          diferenciaACobrar,
          diferenciaFavorComercio,
          totalCompensado,
        } = calcularDiferencia([
          {
            detalles: (venta.ventacambio || []).flatMap(
              (c) => c.cambiodetalles || [],
            ),
          },
        ]);

        const diferenciaCambio = round2(totalRecibido - totalDevuelto);
        // Total histórico: la diferencia a cobrar de un cambio ya es una venta
        // propia. La diferencia a favor del comercio NO suma acá: es un ajuste
        // del cambio, no una venta.
        const totalFinal = Number(venta.total);

        // ============================================================
        // 🔄 Detectar si esta venta es de diferencia (devolución)
        // ============================================================
        let ventaOriginalAsociada = null;
        const cambioQueGenero = await Cambio.findOne({
          where: { id_venta_diferencia: venta.id_venta },
          attributes: ['id_cambio', 'id_venta_original', 'fecha'],
        });

        if (cambioQueGenero) {
          // Esta venta fue generada por un cambio, traer datos de la original
          const ventaQueGenero = await Ventas.findByPk(
            cambioQueGenero.id_venta_original,
            {
              attributes: ['id_venta', 'fecha'],
            },
          );

          if (ventaQueGenero) {
            ventaOriginalAsociada = {
              id_venta: ventaQueGenero.id_venta,
              nro: numeroVisible(ventaQueGenero, 'id_venta', porCorrelativo),
              fecha: ventaQueGenero.fecha,
              esDevolucion: true,
              cambio_asociado: cambioQueGenero.id_cambio,
            };
          }
        }

        return {
          ...venta.toJSON(),
          nro: numeroVisible(venta, 'id_venta', porCorrelativo),
          totalDevuelve: totalDevuelto,
          totalRecibe: totalRecibido,
          diferenciaCambio,
          diferenciaACobrar,
          diferenciaFavorComercio,
          totalCompensado,
          totalFinal,
          ventaOriginalAsociada,
        };
      }),
    );

    res.status(200).json(ventasConTotalFinal);
  } catch (error) {
    console.error('Error al obtener ventas:', error);
    res.status(500).json({ error: 'Error al obtener ventas' });
  }
};

const ventasPorSucursal = async (req, res) => {
  try {
    const id_sucursal = req.params.sucursal;

    // Empleado solo puede ver su propia sucursal
    if (
      req.user.rol === 'empleado' &&
      String(id_sucursal) !== String(req.user.id_sucursal)
    ) {
      return res.status(403).json({ error: 'No tenés acceso a esa sucursal' });
    }

    const { desde, hasta } = req.body;

    if (!desde || !hasta) {
      return res.status(400).json({ error: 'Faltan fechas desde o hasta' });
    }

    const desdeFecha = `${desde}T00:00:00.000Z`;
    const hastaFecha = `${hasta}T23:59:59.999Z`;

    const whereClause = {
      fecha: {
        [Op.between]: [desdeFecha, hastaFecha],
      },
      id_sucursal,
    };

    if (req.user.rol !== 'superadmin') {
      whereClause.id_cliente = req.id_cliente;
    }

    const porCorrelativo = await usaNumeracionCorrelativa(req.id_cliente);

    const ventas = await Ventas.findAll({
      where: whereClause,
      include: [
        {
          model: DetalleVentas,
          as: 'detalles',
          include: [
            {
              model: Productos,
              as: 'producto',
              // attributes opcional
            },
          ],
        },
        { model: Sucursal, as: 'sucursal', attributes: ['nombre'] },
        {
          model: TipoVenta,
          as: 'tipoVenta',
          attributes: ['tipoVenta', 'color'],
        },
        {
          model: Cambio,
          as: 'ventacambio',
          include: [
            {
              model: DetalleCambio,
              as: 'cambiodetalles',
              include: [
                {
                  model: Productos,
                  as: 'detallecambioproducto',
                  attributes: ['nombre'],
                },
              ],
            },
          ],
        },
      ],
      order: ['id_venta'],
    });

    // Calcular totales ajustados por cambios y detectar devoluciones
    const ventasConTotalFinal = await Promise.all(
      ventas.map(async (venta) => {
        // mmm  Importes del cambio con la MISMA regla del registro del cambio
        // (SB/utils/diferenciasCambio.js):
        //   - diferenciaACobrar: el cliente paga (hubo venta de diferencia)
        //   - diferenciaFavorComercio: el comercio retiene (ajuste del cambio)
        const {
          totalDevuelto,
          totalRecibido,
          diferenciaACobrar,
          diferenciaFavorComercio,
          totalCompensado,
        } = calcularDiferencia([
          {
            detalles: (venta.ventacambio || []).flatMap(
              (c) => c.cambiodetalles || [],
            ),
          },
        ]);

        const diferenciaCambio = round2(totalRecibido - totalDevuelto);
        // Total histórico: la diferencia a cobrar de un cambio ya es una venta
        // propia. La diferencia a favor del comercio NO suma acá: es un ajuste
        // del cambio, no una venta.
        const totalFinal = Number(venta.total);

        // ============================================================
        // 🔄 Detectar si esta venta es de diferencia (devolución)
        // ============================================================
        let ventaOriginalAsociada = null;
        const cambioQueGenero = await Cambio.findOne({
          where: { id_venta_diferencia: venta.id_venta },
          attributes: ['id_cambio', 'id_venta_original', 'fecha'],
        });

        if (cambioQueGenero) {
          // Esta venta fue generada por un cambio, traer datos de la original
          const ventaQueGenero = await Ventas.findByPk(
            cambioQueGenero.id_venta_original,
            {
              attributes: ['id_venta', 'fecha'],
            },
          );

          if (ventaQueGenero) {
            ventaOriginalAsociada = {
              id_venta: ventaQueGenero.id_venta,
              nro: numeroVisible(ventaQueGenero, 'id_venta', porCorrelativo),
              fecha: ventaQueGenero.fecha,
              esDevolucion: true,
              cambio_asociado: cambioQueGenero.id_cambio,
            };
          }
        }

        return {
          ...venta.toJSON(),
          nro: numeroVisible(venta, 'id_venta', porCorrelativo),
          totalDevuelve: totalDevuelto,
          totalRecibe: totalRecibido,
          diferenciaCambio,
          diferenciaACobrar,
          diferenciaFavorComercio,
          totalCompensado,
          totalFinal,
          ventaOriginalAsociada,
        };
      }),
    );

    res.status(200).json(ventasConTotalFinal);
  } catch (error) {
    console.error('Error al obtener ventas:', error);
    res.status(500).json({ error: 'Error al obtener ventas' });
  }
};

const { fechaActual } = require('../utils/fechaHelper');

const registrarVenta = async (req, res) => {
  const t = await db.transaction();
  try {
    const { id_tipo_venta, detalles } = req.body;

    // ── 1. Sucursal ────────────────────────────────────────────────────────
    // La venta se registra en la sucursal asignada al usuario. Si el usuario
    // no tiene sucursal (caso del superadmin) no se puede vender.
    const sucursalDelUsuario = req.user?.id_sucursal;

    if (!sucursalDelUsuario) {
      await t.rollback();
      return res.status(400).json({
        error:
          'Tu usuario no tiene sucursal asignada. Pedile a un administrador que la asigne.',
      });
    }

    // La sucursal del body no se toma como authoritative: se usa siempre la
    // del usuario, para no registrar la venta en otra sucursal.
    const sucursalVenta = Number(sucursalDelUsuario);

    // La sucursal debe pertenecer al tenant y estar habilitada.
    const sucursalValida = await Sucursal.findOne({
      where: {
        id_sucursal: sucursalVenta,
        id_cliente: req.id_cliente,
        habilitado: true,
      },
      transaction: t,
    });

    if (!sucursalValida) {
      await t.rollback();
      return res.status(400).json({
        error:
          'La sucursal asignada a tu usuario no pertenece a este cliente o esta deshabilitada.',
      });
    }

    // ── 2. Tipo de venta ───────────────────────────────────────────────────
    // Debe pertenecer al tenant y estar habilitado. El porcentaje se toma del
    // tipo de venta, no del body, para que no se pueda falsear el descuento.
    const tipoVentaValido = await TipoVenta.findOne({
      where: {
        id_tipo: id_tipo_venta,
        id_cliente: req.id_cliente,
        habilitado: true,
      },
      transaction: t,
    });

    if (!tipoVentaValido) {
      await t.rollback();
      return res.status(400).json({
        error:
          'El tipo de venta seleccionado no es valido o no esta habilitado.',
      });
    }

    const porcentaje = Number(tipoVentaValido.porcentajeVenta) || 0;
    const esInteres = tipoVentaValido.tipo_porcentaje === 'interes';

    // ── 3. Detalles ────────────────────────────────────────────────────────
    if (!Array.isArray(detalles) || detalles.length === 0) {
      await t.rollback();
      return res.status(400).json({
        error: 'La venta debe tener al menos un producto',
      });
    }

    for (const item of detalles) {
      const cantidad = Number(item.cantidad);

      if (!Number.isFinite(cantidad) || cantidad <= 0) {
        await t.rollback();
        return res.status(400).json({
          error: `La cantidad del producto ${item.id_producto} debe ser mayor a cero`,
        });
      }
    }

    // ── 4. Productos: del tenant y activos ─────────────────────────────────
    const idsProducto = [
      ...new Set(detalles.map((d) => Number(d.id_producto)).filter(Boolean)),
    ];

    const productos = await Productos.findAll({
      attributes: ['id_producto', 'nombre', 'precio_venta', 'activo', 'publico', 'rubro'],
      where: { id_producto: idsProducto, id_cliente: req.id_cliente },
      transaction: t,
      raw: true,
    });

    const mapaProductos = new Map(
      productos.map((p) => [Number(p.id_producto), p]),
    );

    for (const item of detalles) {
      const idProducto = Number(item.id_producto);
      const producto = mapaProductos.get(idProducto);

      if (!producto) {
        await t.rollback();
        return res.status(400).json({
          error: `El producto con id ${idProducto} no pertenece a este cliente`,
        });
      }

      if (producto.activo === false) {
        await t.rollback();
        return res.status(400).json({
          error: `El producto con id ${idProducto} no esta activo`,
        });
      }
    }

    const fecha = fechaActual();

    const totalBruto = detalles.reduce(
      (acc, item) => acc + Number(item.precio_venta) * Number(item.cantidad),
      0,
    );

    const montoPorcentaje = (totalBruto * porcentaje) / 100;

    // Con 'interes' el porcentaje suma; con 'descuento' resta.
    const totalFinal = esInteres
      ? totalBruto + montoPorcentaje
      : totalBruto - montoPorcentaje;

    // Se guarda con signo para que total = totalBruto - monto_descuento.
    const montoDescuento = esInteres ? -montoPorcentaje : montoPorcentaje;

    const correlativoVenta = await getNextCorrelative(
      req.id_cliente,
      'ventas',
      t,
    );

    const venta = await Ventas.create(
      {
        fecha,
        total: totalFinal,
        porcentaje_aplicado: porcentaje,
        monto_descuento: montoDescuento,
        id_usuario: req.user.id,
        id_sucursal: sucursalVenta,
        id_tipo_venta: tipoVentaValido.id_tipo,
        id_cliente: req.id_cliente,
        correlativo: correlativoVenta,
      },
      { transaction: t },
    );

    // Iterar detalles
    for (const item of detalles) {
      let cantidadRestante = Number(item.cantidad);
      const producto = mapaProductos.get(Number(item.id_producto));

      // Buscar lotes FIFO
      // El tenant se filtra por el lote (detallecompras.id_cliente), que es
      // siempre no nulo. stock_sucursal.id_cliente puede quedar NULL en filas
      // legacy y no debe ocultar stock disponible.
      const lotes = await StockSucursal.findAll({
        where: { id_sucursal: sucursalVenta },
        include: {
          model: DetalleCompra,
          as: 'sucursalDetalleToCompra',
          where: { producto_id: item.id_producto, id_cliente: req.id_cliente },
        },
        order: [
          [
            { model: DetalleCompra, as: 'sucursalDetalleToCompra' },
            'createdAt',
            'ASC',
          ],
        ],
        transaction: t,
      });

      for (const lote of lotes) {
        if (cantidadRestante <= 0) break;
        const disponible = lote.stock;

        if (disponible > 0) {
          const aDescontar = Math.min(disponible, cantidadRestante);

          const precioFinalUnitario = esInteres
            ? producto.precio_venta + (producto.precio_venta * porcentaje) / 100
            : producto.precio_venta -
              (producto.precio_venta * porcentaje) / 100;

          const total = precioFinalUnitario * aDescontar;

          await DetalleVentas.create(
            {
              id_venta: venta.id_venta,
              id_producto: producto.id_producto,
              nombreProducto: producto.nombre,
              cantidad: aDescontar,
              total,
              fecha,
              id_sucursal: sucursalVenta,
              id_detalle_compra: lote.id_detalle_compra,
              id_cliente: req.id_cliente,
              // Copia de la clasificacion al momento de vender: si despues se
              // reclasifica el producto, el historial no cambia.
              publico: producto.publico ?? null,
              rubro: producto.rubro ?? null,
            },
            { transaction: t },
          );

          // Descontar del lote
          lote.stock -= aDescontar;
          await lote.save({ transaction: t });

          cantidadRestante -= aDescontar;
        }
      }

      if (cantidadRestante > 0) {
        await t.rollback();
        return res.status(400).json({
          error: `Stock insuficiente para el producto ${item.id_producto} en la sucursal ${sucursalVenta}`,
        });
      }
    }

    await t.commit();
    res.status(200).json({ ok: true, venta });
  } catch (error) {
    await t.rollback();
    console.error('❌ Error al registrar venta:', error.message);
    res.status(500).json({ ok: false, error: error.message });
  }
};

/* const deleteVenta = async (req, res) => {
  const { id } = req.params; // ID de la venta a eliminar
  console.log('REQ.Params', req.params);

  const t = await db.transaction();

  try {
    // Buscar la venta
    const venta = await Ventas.findByPk(id, {
      include: [
        {
          model: DetalleVentas,
          as: 'detalles',
        },
      ],
      transaction: t,
    });

    if (!venta) {
      await t.rollback();
      return res.status(404).json({ error: 'Venta no encontrada' });
    }

    console.log('hasta aca llego ', venta);
    console.log('detalles compras', venta.detalles);

    // Restaurar stock en los lotes originales
    for (const detalle of venta.detalles) {
      const lote = await DetalleCompra.findByPk(detalle.id_detalle_compra, {
        transaction: t,
      });

      if (lote) {
        await lote.increment('stock_disponible', {
          by: detalle.cantidad,
          transaction: t,
        });
      }
    }

    // Eliminar detalles de la venta
    await DetalleVentas.destroy({
      where: { id_venta: id },
      transaction: t,
    });

    // Eliminar la venta
    await Ventas.destroy({
      where: { id_venta: id },
      transaction: t,
    });

    await t.commit();
    res.status(200).json({ message: 'Venta eliminada y stock restaurado' });
  } catch (error) {
    await t.rollback();
    console.error('Error al eliminar venta:', error);
    res.status(500).json({
      error: 'Error al eliminar la venta',
      details: error.message,
    });
  }
}; */

const deleteVenta = async (req, res) => {
  const { id } = req.params;

  const t = await db.transaction();
  try {
    const ventaWhere =
      req.user.rol === 'superadmin'
        ? { id_venta: id }
        : { id_venta: id, id_cliente: req.id_cliente };

    const venta = await Ventas.findOne({ where: ventaWhere, transaction: t });
    if (!venta) {
      await t.rollback();
      return res.status(404).json({ error: 'Venta no encontrada' });
    }

    // ==========================================================
    // Bloquear si la venta tiene cambios asociados. Sus filas ya
    // movieron stock (devoluciones/recepciones) y el cambio
    // referenciaría una venta inexistente.
    // ==========================================================
    if (venta.tiene_cambios) {
      await t.rollback();
      return res.status(400).json({
        ok: false,
        error: 'La venta tiene cambios asociados y no se puede eliminar',
      });
    }

    const cambioReferido = await Cambio.findOne({
      where: {
        [Op.or]: [{ id_venta_original: id }, { id_venta_diferencia: id }],
      },
      transaction: t,
    });
    if (cambioReferido) {
      await t.rollback();
      return res.status(400).json({
        ok: false,
        error: 'La venta tiene cambios asociados y no se puede eliminar',
      });
    }

    const detalleConCambio = await DetalleVentas.findOne({
      where: {
        id_venta: id,
        [Op.or]: [
          { es_reversado: true },
          { id_cambio_asociado: { [Op.ne]: null } },
        ],
      },
      transaction: t,
    });
    if (detalleConCambio) {
      await t.rollback();
      return res.status(400).json({
        ok: false,
        error: 'La venta tiene cambios asociados y no se puede eliminar',
      });
    }

    const detalles = await DetalleVentas.findAll({
      where: { id_venta: id },
      transaction: t,
    });

    for (const detalle of detalles) {
      // Las filas revertidas ya devolvieron stock en su cambio: no restaurar.
      if (detalle.es_reversado) continue;

      // Verificar que exista el id_detalle_compra
      if (!detalle.id_detalle_compra) {
        throw new Error(
          `Detalle sin id_detalle_compra, no se puede restaurar stock`,
        );
      }

      const stock = await StockSucursal.findOne({
        where: {
          id_sucursal: detalle.id_sucursal,
          id_detalle_compra: detalle.id_detalle_compra,
        },
        transaction: t,
      });

      if (stock) {
        stock.stock += detalle.cantidad;
        await stock.save({ transaction: t });
      } else {
        // Si no existía, lo creamos
        await StockSucursal.create(
          {
            id_sucursal: detalle.id_sucursal,
            id_detalle_compra: detalle.id_detalle_compra,
            stock: detalle.cantidad,
            id_cliente: venta.id_cliente,
          },
          { transaction: t },
        );
      }

      await detalle.destroy({ transaction: t });
    }

    await venta.destroy({ transaction: t });
    await t.commit();

    return res
      .status(200)
      .json({ ok: true, mensaje: 'Venta eliminada y stock restaurado' });
  } catch (error) {
    await t.rollback();
    console.error('❌ Error al eliminar venta:', error.message);
    return res.status(500).json({ ok: false, error: error.message });
  }
};

/*  ESTA FUNCION LA REEMPLACE POR obtenerVentaConHistorialYVigentes QUE CONTEMPLA HACER CAMBIOS DE CAMBIOS*/

/**
 * Resuelve una venta a partir de un numero que el usuario tipea.
 *
 * En las tiendas con numeracion propia el numero que ve el usuario es el
 * correlativo; en las demas es el id. Se busca primero por id y, si no
 * aparece, por correlativo (siempre filtrando por tenant).
 *
 * @param {number|string} numero
 * @param {object} req
 * @returns {Promise<{id_venta:number}|null>}
 */
const resolverVentaPorNumero = async (numero, req) => {
  const valor = parseInt(numero, 10);
  if (!Number.isInteger(valor)) return null;

  const base =
    req.user.rol === 'superadmin' ? {} : { id_cliente: req.id_cliente };

  let venta = await Ventas.findOne({
    where: { ...base, id_venta: valor },
    attributes: ['id_venta'],
  });
  if (venta) return venta;

  const porCorrelativo = await usaNumeracionCorrelativa(req.id_cliente);
  if (!porCorrelativo) return null;

  // Un correlativo es unico dentro del tenant.
  venta = await Ventas.findOne({
    where: { ...base, correlativo: valor },
    attributes: ['id_venta'],
  });
  return venta;
};

const obtenerVentaConHistorialYVigentes = async (req, res) => {
  const numeroIngresado = req.params.id_venta;

  try {
    const ventaResuelta = await resolverVentaPorNumero(numeroIngresado, req);

    if (!ventaResuelta) {
      return res.status(404).json({
        error: 'La venta no existe',
      });
    }

    const id_venta_inicial = ventaResuelta.id_venta;

    const ventaWhere =
      req.user.rol === 'superadmin'
        ? { id_venta: id_venta_inicial }
        : { id_venta: id_venta_inicial, id_cliente: req.id_cliente };

    const ventaBase = await Ventas.findOne({
      where: ventaWhere,
      attributes: ['id_venta', 'id_sucursal'],
    });

    if (!ventaBase) {
      return res.status(404).json({
        error: 'La venta no existe',
      });
    }

    // ============================================================
    // 🔐 2) Validar sucursal (solo empleado)
    // ============================================================
    if (
      req.user.rol === 'empleado' &&
      ventaBase.id_sucursal !== req.user.id_sucursal
    ) {
      return res.status(403).json({
        error: 'La venta pertenece a otra sucursal',
      });
    }

    // ============================================================
    // 3) Ahora si traer la venta completa
    // ============================================================

    const ventaOriginalWhere =
      req.user.rol === 'superadmin'
        ? { id_venta: id_venta_inicial }
        : { id_venta: id_venta_inicial, id_cliente: req.id_cliente };

    const ventaOriginal = await Ventas.findOne({
      where: ventaOriginalWhere,
      attributes: ['id_venta', 'total', 'fecha', 'id_sucursal', 'correlativo'],
      include: [
        {
          model: DetalleVentas,
          as: 'detalles',
          attributes: [
            'id_detalleventa',
            'cantidad',
            'total',
            'id_detalle_compra',
            'id_producto',
          ],
          include: [
            {
              model: Productos,
              as: 'producto',
              attributes: ['id_producto', 'nombre', 'precio_venta'],
            },
          ],
        },
        {
          // La sucursal de la venta: el cambio se registra en ella
          model: Sucursal,
          as: 'sucursal',
          attributes: ['nombre'],
        },
      ],
    });

    if (!ventaOriginal) {
      return res.status(404).json({ error: 'Venta no encontrada' });
    }

    // 2) OBTENER TODOS LOS CAMBIOS DE ESTA VENTA
    const cambios = await Cambio.findAll({
      where: { id_venta_original: id_venta_inicial },
      attributes: [
        'id_cambio',
        'fecha',
        'observaciones',
        'id_venta_diferencia',
        'correlativo',
      ],
      include: [
        {
          model: DetalleCambio,
          as: 'cambiodetalles',
          attributes: [
            'id_detalle_cambio',
            'producto_id',
            'cantidad',
            'precio_unitario',
            'tipo',
            'reemplazado',
            'id_detalle_compra',
          ],
          include: [
            {
              model: Productos,
              as: 'detallecambioproducto',
              attributes: ['id_producto', 'nombre', 'precio_venta'],
            },
          ],
        },
      ],
      order: [['fecha', 'ASC']], // Ordenar por fecha ascendente
    });

    const porCorrelativo = await usaNumeracionCorrelativa(req.id_cliente);

    // Numero que ve el usuario de la venta generada por cada cambio.
    const nroDeVentaDiferencia = new Map();
    const idsDiferencia = cambios
      .map((c) => c.id_venta_diferencia)
      .filter((id) => id != null);
    if (idsDiferencia.length) {
      const ventasDiferencia = await Ventas.findAll({
        where: { id_venta: idsDiferencia },
        attributes: ['id_venta', 'correlativo'],
      });
      for (const v of ventasDiferencia) {
        nroDeVentaDiferencia.set(
          v.id_venta,
          numeroVisible(v, 'id_venta', porCorrelativo),
        );
      }
    }

    // 3) FORMATEAR VENTA ORIGINAL
    const ventaOriginalFormateada = {
      nro: numeroVisible(ventaOriginal, 'id_venta', porCorrelativo),
      correlativo: ventaOriginal.correlativo,
      id_venta: ventaOriginal.id_venta,
      fecha: ventaOriginal.fecha,
      total: ventaOriginal.total,
      id_sucursal: ventaOriginal.id_sucursal,
      sucursal: ventaOriginal.sucursal?.nombre ?? null,
      productos: ventaOriginal.detalles.map((d) => ({
        id_producto: d.producto?.id_producto || d.id_producto,
        nombre: d.producto?.nombre || null,
        cantidad: d.cantidad,
        precio_unitario: Number(d.total),
        id_detalle_compra: d.id_detalle_compra,
        id_detalle_venta: d.id_detalleventa,
      })),
    };

    // 4) FORMATEAR CAMBIOS
    const cambiosFormateados = cambios.map((cambio, index) => {
      const devueltos = cambio.cambiodetalles
        .filter((dc) => dc.tipo === 'devuelve')
        .map((dc) => ({
          id_detalle_cambio: dc.id_detalle_cambio,
          id_producto: dc.detallecambioproducto?.id_producto || dc.producto_id,
          nombre: dc.detallecambioproducto?.nombre || null,
          cantidad: dc.cantidad,
          precio_unitario: Number(dc.precio_unitario),
          id_detalle_compra: dc.id_detalle_compra,
          reemplazado: dc.reemplazado,
        }));

      const recibidos = cambio.cambiodetalles
        .filter((dc) => dc.tipo === 'recibe')
        .map((dc) => ({
          id_detalle_cambio: dc.id_detalle_cambio,
          id_producto: dc.detallecambioproducto?.id_producto || dc.producto_id,
          nombre: dc.detallecambioproducto?.nombre || null,
          cantidad: dc.cantidad,
          precio_unitario: Number(dc.precio_unitario),
          id_detalle_compra: dc.id_detalle_compra,
          reemplazado: dc.reemplazado,
        }));

      // Importes del cambio, con nombre explicito (misma regla que el
      // registro del cambio): el saldo va a cobrar o queda a favor del
      // comercio. El frontend los muestra tal cual.
      const totales = calcularDiferencia([cambio]);

      return {
        numero: index + 1,
        id_cambio: cambio.id_cambio,
        nro: numeroVisible(cambio, 'id_cambio', porCorrelativo),
        fecha: cambio.fecha,
        observaciones: cambio.observaciones,
        id_venta_diferencia: cambio.id_venta_diferencia,
        nro_venta_diferencia:
          nroDeVentaDiferencia.get(cambio.id_venta_diferencia) ??
          cambio.id_venta_diferencia,
        ...totales,
        devueltos,
        recibidos,
      };
    });

    // 5) CALCULAR PRODUCTOS VIGENTES CORRECTAMENTE
    let vigentes = [];

    if (cambios.length > 0) {
      // ============================================================
      // LÓGICA CORREGIDA: Calcular vigentes considerando TODO
      // ============================================================

      // Paso 1: Crear un mapa con los productos originales
      const mapaVigentes = new Map();

      ventaOriginal.detalles.forEach((d) => {
        const key = `${d.id_producto}_${d.id_detalle_compra}`;
        mapaVigentes.set(key, {
          id_producto: d.producto?.id_producto || d.id_producto,
          nombre: d.producto?.nombre || null,
          cantidad: d.cantidad,
          precio_unitario: Number(d.total),
          id_detalle_compra: d.id_detalle_compra,
          id_detalle_venta: d.id_detalleventa,
          origen: 'original',
        });
      });

      // Paso 2: Procesar TODOS los cambios en orden cronológico
      cambios.forEach((cambio) => {
        cambio.cambiodetalles.forEach((dc) => {
          const key = `${dc.producto_id}_${dc.id_detalle_compra}`;

          if (dc.tipo === 'devuelve') {
            // Restar cantidad devuelta del producto original
            if (mapaVigentes.has(key)) {
              const producto = mapaVigentes.get(key);
              producto.cantidad -= dc.cantidad;

              // Si la cantidad llega a 0 o menos, eliminar del mapa
              if (producto.cantidad <= 0) {
                mapaVigentes.delete(key);
              }
            }
          } else if (dc.tipo === 'recibe') {
            // Agregar o sumar cantidad recibida
            if (mapaVigentes.has(key)) {
              // Si ya existe (mismo producto y lote), sumar cantidad
              const producto = mapaVigentes.get(key);
              producto.cantidad += dc.cantidad;
            } else {
              // Si es un producto nuevo, agregarlo
              mapaVigentes.set(key, {
                id_producto:
                  dc.detallecambioproducto?.id_producto || dc.producto_id,
                nombre: dc.detallecambioproducto?.nombre || null,
                cantidad: dc.cantidad,
                precio_unitario: Number(dc.precio_unitario),
                id_detalle_compra: dc.id_detalle_compra,
                id_detalle_cambio: dc.id_detalle_cambio,
                origen: 'cambio',
              });
            }
          }
        });
      });

      // Paso 3: Convertir el mapa a array
      vigentes = Array.from(mapaVigentes.values());
    } else {
      // Si no hay cambios, los vigentes son los de la venta original
      vigentes = ventaOriginal.detalles.map((d) => ({
        id_producto: d.producto?.id_producto || d.id_producto,
        nombre: d.producto?.nombre || null,
        cantidad: d.cantidad,
        precio_unitario: Number(d.total),
        id_detalle_compra: d.id_detalle_compra,
        id_detalle_venta: d.id_detalleventa,
        origen: 'original',
      }));
    }

    // 6) RESPUESTA FINAL
    return res.status(200).json({
      ventaOriginal: ventaOriginalFormateada,
      cambios: cambiosFormateados,
      vigentes: vigentes,
    });
  } catch (error) {
    console.error('❌ Error al obtener historial y productos vigentes:', error);
    return res.status(500).json({
      error: 'Error al obtener historial y productos vigentes',
    });
  }
};

module.exports = {
  allVentas,
  /*  addVentas, */
  desdeHasta,
  deleteVenta,
  registrarVenta,
  /*  ventaDetalles, */
  ventasPorSucursal,
  obtenerVentaConHistorialYVigentes,
};
