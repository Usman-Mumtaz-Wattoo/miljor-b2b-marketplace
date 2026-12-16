// =============================================================================
// src/services/inventoryAllocationService.js
// MilJor Inventory Allocation Unit Normalization & Fulfillment Lifecycle Service
//
// Enforces core inventory invariants (Phases R8-A & R8-A3):
// 1. Every supplier_inventory_allocations row MUST be stored in the canonical
//    commercial unit of its supplier_listings.pricing_unit, converted via
//    exact BigInt decimal arithmetic and verified SKU-specific packaging rules.
// 2. Every allocation quantity MUST satisfy MySQL DECIMAL(12,4) bounds
//    (0.0001 to 99999999.9999; max 8 integer digits, 4 fractional digits)
//    before any database INSERT or UPDATE.
// 3. ORDER_DIRECT allocations MUST transition COMMITTED -> FULFILLED atomically
//    and idempotently when their associated order reaches fulfillment confirmation.
// =============================================================================

const unitConversionService = require('./unitConversionService');
const exactDecimal = require('./exactDecimal');

const ALLOCATION_MAX_INT_DIGITS = 8;
const ALLOCATION_SCALE = 4;

function createError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * Validates that a positive quantity fits MySQL supplier_inventory_allocations.allocated_qty
 * schema bounds: DECIMAL(12,4) -> strictly positive, max 8 integer digits, max 4 fractional digits
 * (0.0001 through 99999999.9999).
 *
 * @param {string|number} value - Quantity value to validate
 * @returns {string} Canonical 4-decimal string (e.g. '2.0000')
 */
function validateAllocationDecimal12_4(value) {
  if (value === null || value === undefined || typeof value === 'boolean') {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be a positive decimal number.', 400);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be a finite positive number.', 400);
  }
  const raw = String(value).trim();
  if (!raw || /[eE]/.test(raw)) {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be a standard positive decimal number.', 400);
  }

  let canonical;
  try {
    canonical = exactDecimal.toCanonical(raw, ALLOCATION_SCALE);
  } catch (err) {
    if (/scale overflow/i.test(err.message)) {
      throw createError(
        'INVALID_INVENTORY_PRECISION',
        'Allocation quantity exceeds the supported 4-decimal inventory ledger precision.',
        400
      );
    }
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity is invalid.', 400);
  }

  if (canonical.startsWith('-') || !exactDecimal.exactDecimalGte(canonical, '0.0001', ALLOCATION_SCALE)) {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be strictly positive (at least 0.0001).', 400);
  }

  const intPart = canonical.split('.')[0];
  if (intPart.length > ALLOCATION_MAX_INT_DIGITS) {
    throw createError(
      'ALLOCATION_QUANTITY_OUT_OF_RANGE',
      'Allocation quantity exceeds the maximum supported inventory ledger capacity (99,999,999.9999).',
      400
    );
  }

  return canonical;
}

/**
 * Normalizes a requested allocation quantity into the canonical commercial unit
 * of the target supplier listing (supplier_listings.pricing_unit) using exact
 * BigInt decimal arithmetic and enforces DECIMAL(12,4) bounds.
 *
 * Rejects incompatible, unsupported, imprecise, out-of-range, or ambiguous
 * unit conversions with a sanitized 4xx error before any database mutation occurs.
 *
 * @param {Object} params
 * @param {string|number} params.quantity - Requested quantity in sourceUnit
 * @param {string} params.sourceUnit - Unit of the requested quantity
 * @param {Object} params.listing - Authoritative supplier_listings row (must include pricing_unit)
 * @param {Object|null} [params.spec] - Verified SKU/spec packaging metadata ({ supplier_sku_id, pack_size, pack_unit, purchasing_unit })
 * @returns {{ allocatedQty: string, unit: string, converted: boolean }}
 */
function normalizeAllocationQuantityToListingUnit({ quantity, sourceUnit, listing, spec = null }) {
  if (!listing || typeof listing !== 'object') {
    throw createError('INVALID_LISTING', 'Supplier listing is required for inventory allocation.', 400);
  }

  const canonicalListingUnit = unitConversionService.normalizeUnit(listing.pricing_unit);
  if (!canonicalListingUnit) {
    throw createError('INVALID_LISTING_UNIT', 'Supplier listing does not define a valid canonical pricing unit.', 400);
  }

  const canonicalSourceUnit = unitConversionService.normalizeUnit(sourceUnit);
  if (!canonicalSourceUnit) {
    throw createError('INVALID_ALLOCATION_UNIT', 'Allocation quantity unit is missing or invalid.', 400);
  }

  // Validate raw quantity syntax & positivity before any conversion (no IEEE-754 float math)
  if (quantity === null || quantity === undefined || typeof quantity === 'boolean') {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be a positive number.', 400);
  }
  if (typeof quantity === 'number' && !Number.isFinite(quantity)) {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be a finite positive number.', 400);
  }
  const rawQtyStr = String(quantity).trim();
  if (!rawQtyStr || /[eE]/.test(rawQtyStr) || !/^\d+(?:\.\d+)?$/.test(rawQtyStr) || !/[1-9]/.test(rawQtyStr)) {
    throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity must be a positive decimal number.', 400);
  }

  if (canonicalSourceUnit === canonicalListingUnit) {
    const allocatedQty = validateAllocationDecimal12_4(rawQtyStr);
    return { allocatedQty, unit: canonicalListingUnit, converted: false };
  }

  // Only pass verified positive pack packaging metadata to unitConversionService.
  // Never allow negative, zero, NaN, Infinity, or incomplete pack specs to guess a conversion.
  let verifiedSpec = null;
  if (spec && typeof spec === 'object') {
    const rawPackSize = spec.pack_size;
    const packSizeStr = (rawPackSize !== null && rawPackSize !== undefined && typeof rawPackSize !== 'boolean')
      ? String(rawPackSize).trim()
      : '';
    const packUnitNorm = unitConversionService.normalizeUnit(spec.pack_unit);
    const purchasingUnitNorm = unitConversionService.normalizeUnit(spec.purchasing_unit);
    if (
      packSizeStr &&
      !/[eE]/.test(packSizeStr) &&
      /^\d+(?:\.\d+)?$/.test(packSizeStr) &&
      Number(packSizeStr) > 0 &&
      Number.isFinite(Number(packSizeStr)) &&
      packUnitNorm
    ) {
      verifiedSpec = {
        supplier_sku_id: spec.supplier_sku_id != null ? Number(spec.supplier_sku_id) : undefined,
        pack_size: packSizeStr,
        pack_unit: packUnitNorm,
        purchasing_unit: purchasingUnitNorm || undefined
      };
    }
  }

  let exactConverted;
  try {
    exactConverted = unitConversionService.convertQuantityExact(
      rawQtyStr,
      canonicalSourceUnit,
      canonicalListingUnit,
      verifiedSpec,
      ALLOCATION_SCALE
    );
  } catch (convErr) {
    if (convErr.code === 'INVALID_INVENTORY_PRECISION') {
      throw createError(
        'INVALID_INVENTORY_PRECISION',
        `Converted allocation quantity in '${canonicalListingUnit}' exceeds supported 4-decimal ledger precision.`,
        400
      );
    }
    if (convErr.code === 'INVALID_QUANTITY') {
      throw createError('INVALID_ALLOCATION_QUANTITY', 'Allocation quantity or packaging size is invalid.', 400);
    }
    throw createError(
      'ALLOCATION_UNIT_INCOMPATIBLE',
      `Cannot convert allocation quantity from '${canonicalSourceUnit}' to listing unit '${canonicalListingUnit}' with the listing's verified packaging specification.`,
      400
    );
  }

  const allocatedQty = validateAllocationDecimal12_4(exactConverted);
  return { allocatedQty, unit: canonicalListingUnit, converted: true };
}

/**
 * Transitions COMMITTED ORDER_DIRECT inventory allocations for a fulfilled order
 * to FULFILLED within the caller's active database transaction.
 *
 * Idempotent: repeating on an already-FULFILLED order affects 0 rows and never
 * mutates allocated_qty, unit, or non-COMMITTED rows, and never releases
 * fulfilled stock back to available inventory.
 *
 * @param {Object} connection - Active transactional MySQL connection
 * @param {number|string} orderId - Fulfilled order ID (matches reference_id)
 * @returns {Promise<{ affectedRows: number }>}
 */
async function fulfillOrderDirectAllocations(connection, orderId) {
  const oid = Number(orderId);
  if (!Number.isInteger(oid) || oid <= 0) {
    return { affectedRows: 0 };
  }

  const [result] = await connection.query(
    `UPDATE supplier_inventory_allocations
     SET status = 'FULFILLED',
         updated_at = NOW()
     WHERE allocation_type = 'ORDER_DIRECT'
       AND reference_id = ?
       AND status = 'COMMITTED'`,
    [oid]
  );

  return { affectedRows: Number(result?.affectedRows || 0) };
}

module.exports = {
  ALLOCATION_MAX_INT_DIGITS,
  ALLOCATION_SCALE,
  validateAllocationDecimal12_4,
  normalizeAllocationQuantityToListingUnit,
  fulfillOrderDirectAllocations
};
