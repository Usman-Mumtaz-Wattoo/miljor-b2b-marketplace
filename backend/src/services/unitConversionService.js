// =============================================================================
// src/services/unitConversionService.js
// MilJor Packaging & Unit Conversion Service
// Enforces strict physical dimension integrity (Mass vs Volume separation)
// =============================================================================

class UnitConversionService {
  constructor() {
    this.MASS_UNITS = new Set(['kg', 'g', 'gram', 'kilogram', 'ton']);
    this.VOLUME_UNITS = new Set(['l', 'litre', 'liter', 'ml', 'millilitre', 'milliliter']);
    this.DISCRETE_PACKAGING_UNITS = new Set(['bag', 'tin', 'carton', 'box', 'piece', 'can', 'pack']);
  }

  // Normalize unit strings to canonical form
  normalizeUnit(unit) {
    if (!unit || typeof unit !== 'string') return '';
    const u = unit.trim().toLowerCase();
    if (['kg', 'kilogram'].includes(u)) return 'kg';
    if (['g', 'gram'].includes(u)) return 'g';
    if (['l', 'litre', 'liter'].includes(u)) return 'L';
    if (['ml', 'millilitre', 'milliliter'].includes(u)) return 'mL';
    if (['bag', 'bags'].includes(u)) return 'bag';
    if (['tin', 'tins'].includes(u)) return 'tin';
    if (['carton', 'cartons'].includes(u)) return 'carton';
    if (['piece', 'pieces', 'pc'].includes(u)) return 'piece';
    if (['can', 'cans'].includes(u)) return 'can';
    return u;
  }

  isMassUnit(unit) {
    return this.MASS_UNITS.has(this.normalizeUnit(unit).toLowerCase());
  }

  isVolumeUnit(unit) {
    return this.VOLUME_UNITS.has(this.normalizeUnit(unit).toLowerCase());
  }

  isDiscreteUnit(unit) {
    const normalized = this.normalizeUnit(unit).toLowerCase();
    if (this.DISCRETE_PACKAGING_UNITS.has(normalized)) return true;
    // B4-G: Suppliers may name physical purchasing packs (e.g. bundle, drum,
    // sack). Any valid non-mass/non-volume purchasing unit is indivisible.
    return Boolean(normalized && /^[a-z][a-z0-9_-]{0,29}$/.test(normalized) &&
      !this.isMassUnit(normalized) && !this.isVolumeUnit(normalized));
  }

  // Check if two units are physically dimensionally compatible
  areUnitsCompatible(fromUnit, toUnit) {
    const from = this.normalizeUnit(fromUnit);
    const to = this.normalizeUnit(toUnit);

    if (from === to) return true;

    const fromMass = this.isMassUnit(from);
    const toMass = this.isMassUnit(to);
    if (fromMass && toMass) return true;

    const fromVol = this.isVolumeUnit(from);
    const toVol = this.isVolumeUnit(to);
    if (fromVol && toVol) return true;

    return false;
  }

  // Parse a strictly positive decimal literal (string or number) into exact BigInt parts
  // without IEEE-754 floating-point arithmetic. Rejects negative, zero, NaN, Infinity,
  // and scientific notation.
  _parsePositiveDecimal(raw, label = 'Quantity') {
    if (raw === null || raw === undefined || typeof raw === 'boolean') {
      throw Object.assign(new Error(`${label} must be a positive decimal number`), { code: 'INVALID_QUANTITY', statusCode: 400 });
    }
    if (typeof raw === 'number' && !Number.isFinite(raw)) {
      throw Object.assign(new Error(`${label} must be a finite positive number`), { code: 'INVALID_QUANTITY', statusCode: 400 });
    }
    const str = String(raw).trim();
    if (!str || /[eE]/.test(str)) {
      throw Object.assign(new Error(`${label} must be a standard positive decimal without scientific notation`), { code: 'INVALID_QUANTITY', statusCode: 400 });
    }
    const match = str.match(/^(\d+)(?:\.(\d+))?$/);
    if (!match) {
      throw Object.assign(new Error(`${label} must be a positive number`), { code: 'INVALID_QUANTITY', statusCode: 400 });
    }
    const intPart = match[1].replace(/^0+(?=\d)/, '');
    const fracPart = match[2] || '';
    const digits = BigInt(intPart + fracPart);
    if (digits <= 0n) {
      throw Object.assign(new Error(`${label} must be a positive number`), { code: 'INVALID_QUANTITY', statusCode: 400 });
    }
    return { digits, scale: fracPart.length };
  }

  _formatScaledBigInt(scaledValue, scale) {
    const raw = scaledValue.toString().padStart(scale + 1, '0');
    if (scale === 0) return raw;
    const intPart = raw.slice(0, -scale);
    const fracPart = raw.slice(-scale);
    return `${intPart}.${fracPart}`;
  }

  _exactMultiplyToScale(a, b, targetScale = 4) {
    const product = a.digits * b.digits;
    const totalScale = a.scale + b.scale;
    if (totalScale <= targetScale) {
      const factor = 10n ** BigInt(targetScale - totalScale);
      return this._formatScaledBigInt(product * factor, targetScale);
    }
    const divisor = 10n ** BigInt(totalScale - targetScale);
    if (product % divisor !== 0n) {
      throw Object.assign(
        new Error(`Converted quantity exceeds exact ${targetScale}-decimal precision`),
        { code: 'INVALID_INVENTORY_PRECISION', statusCode: 400 }
      );
    }
    return this._formatScaledBigInt(product / divisor, targetScale);
  }

  _exactDivideToScale(a, b, targetScale = 4) {
    const numerator = a.digits * (10n ** BigInt(b.scale + targetScale));
    const denominator = b.digits * (10n ** BigInt(a.scale));
    if (numerator % denominator !== 0n) {
      throw Object.assign(
        new Error(`Converted quantity cannot be represented exactly at ${targetScale} decimal places`),
        { code: 'INVALID_INVENTORY_PRECISION', statusCode: 400 }
      );
    }
    return this._formatScaledBigInt(numerator / denominator, targetScale);
  }

  /**
   * Exact BigInt decimal unit conversion returning a canonical fixed-scale decimal string.
   * Performs zero IEEE-754 floating-point arithmetic and never silently rounds.
   */
  convertQuantityExact(quantity, fromUnit, toUnit, spec = null, targetScale = 4) {
    const qtyDec = this._parsePositiveDecimal(quantity, 'Quantity');
    const from = this.normalizeUnit(fromUnit);
    const to = this.normalizeUnit(toUnit);

    if (!from || !to) {
      throw Object.assign(new Error('Source and target units are required'), { code: 'INVALID_UNIT', statusCode: 400 });
    }

    if (from === to) {
      return this._exactMultiplyToScale(qtyDec, { digits: 1n, scale: 0 }, targetScale);
    }

    // Strict validation: NEVER allow converting Mass (kg/g) directly to Volume (L/mL) without physical density
    if ((this.isMassUnit(from) && this.isVolumeUnit(to)) || (this.isVolumeUnit(from) && this.isMassUnit(to))) {
      throw Object.assign(
        new Error(`Incompatible unit dimensions: Cannot convert between mass (${from}) and volume (${to}). 16L is not 16kg.`),
        { code: 'ALLOCATION_UNIT_INCOMPATIBLE', statusCode: 400 }
      );
    }

    // Mass conversion (exact BigInt powers of 10)
    if (this.isMassUnit(from) && this.isMassUnit(to)) {
      if (from === 'kg' && to === 'g') return this._exactMultiplyToScale(qtyDec, { digits: 1000n, scale: 0 }, targetScale);
      if (from === 'g' && to === 'kg') return this._exactDivideToScale(qtyDec, { digits: 1000n, scale: 0 }, targetScale);
    }

    // Volume conversion (exact BigInt powers of 10)
    if (this.isVolumeUnit(from) && this.isVolumeUnit(to)) {
      if (from === 'L' && to === 'mL') return this._exactMultiplyToScale(qtyDec, { digits: 1000n, scale: 0 }, targetScale);
      if (from === 'mL' && to === 'L') return this._exactDivideToScale(qtyDec, { digits: 1000n, scale: 0 }, targetScale);
    }

    // Discrete packaging conversion using verified positive specification pack_size
    if (spec && spec.pack_size !== null && spec.pack_size !== undefined && spec.pack_unit) {
      const packSizeDec = this._parsePositiveDecimal(spec.pack_size, 'Pack size');
      const packUnit = this.normalizeUnit(spec.pack_unit);
      const skuPurchasingUnit = this.normalizeUnit(spec.purchasing_unit);
      const matchesPurchasing = (unit) => skuPurchasingUnit === unit ||
        (!spec.supplier_sku_id &&
          this.DISCRETE_PACKAGING_UNITS.has(unit.toLowerCase()) &&
          (!skuPurchasingUnit || this.DISCRETE_PACKAGING_UNITS.has(skuPurchasingUnit.toLowerCase())));

      if (this.isDiscreteUnit(from) && matchesPurchasing(from) && to === packUnit) {
        return this._exactMultiplyToScale(qtyDec, packSizeDec, targetScale);
      }

      if (from === packUnit && this.isDiscreteUnit(to) && matchesPurchasing(to)) {
        return this._exactDivideToScale(qtyDec, packSizeDec, targetScale);
      }
    }

    throw Object.assign(
      new Error(`Unsupported conversion from '${fromUnit}' to '${toUnit}'`),
      { code: 'ALLOCATION_UNIT_INCOMPATIBLE', statusCode: 400 }
    );
  }

  // Convert quantity between compatible units (numeric return for legacy callers)
  convertQuantity(quantity, fromUnit, toUnit, spec = null) {
    const qty = Number(quantity);
    if (isNaN(qty) || qty <= 0) {
      throw new Error('Quantity must be a positive number');
    }

    const from = this.normalizeUnit(fromUnit);
    const to = this.normalizeUnit(toUnit);

    if (from === to) return qty;

    // Strict validation: NEVER allow converting Mass (kg/g) directly to Volume (L/mL) without physical density
    if ((this.isMassUnit(from) && this.isVolumeUnit(to)) || (this.isVolumeUnit(from) && this.isMassUnit(to))) {
      throw new Error(`Incompatible unit dimensions: Cannot convert between mass (${from}) and volume (${to}). 16L is not 16kg.`);
    }

    // Mass conversion
    if (this.isMassUnit(from) && this.isMassUnit(to)) {
      if (from === 'kg' && to === 'g') return qty * 1000;
      if (from === 'g' && to === 'kg') return qty / 1000;
    }

    // Volume conversion
    if (this.isVolumeUnit(from) && this.isVolumeUnit(to)) {
      if (from === 'L' && to === 'mL') return qty * 1000;
      if (from === 'mL' && to === 'L') return qty / 1000;
    }

    // Discrete packaging conversion using specification pack_size
    if (spec && spec.pack_size && spec.pack_unit) {
      const packSize = Number(spec.pack_size);
      const packUnit = this.normalizeUnit(spec.pack_unit);

      // From packs (e.g., bags/tins) to base units (e.g. kg, L)
      const skuPurchasingUnit = this.normalizeUnit(spec.purchasing_unit);
      const matchesPurchasing = (unit) => skuPurchasingUnit === unit ||
        // Historical global specs predate supplier-owned SKU packs and allowed
        // standard bag/pack/tin aliases. Keep only that legacy bridge compatible.
        (!spec.supplier_sku_id &&
          this.DISCRETE_PACKAGING_UNITS.has(unit.toLowerCase()) &&
          (!skuPurchasingUnit || this.DISCRETE_PACKAGING_UNITS.has(skuPurchasingUnit.toLowerCase())));
      if (this.isDiscreteUnit(from) && matchesPurchasing(from) && to === packUnit) {
        return qty * packSize;
      }

      // From base units to packs; do not accept any arbitrary unrelated unit.
      if (from === packUnit && this.isDiscreteUnit(to) && matchesPurchasing(to)) {
        return qty / packSize;
      }
    }

    throw new Error(`Unsupported conversion from '${fromUnit}' to '${toUnit}'`);
  }

  // Validate price and quantity inputs for sanity
  validateQuantityAndPrice(quantity, price) {
    const q = Number(quantity);
    const p = Number(price);

    if (isNaN(q) || q <= 0) {
      return { valid: false, code: 'INVALID_QUANTITY', message: 'Quantity must be a strictly positive number' };
    }
    if (isNaN(p) || p <= 0) {
      return { valid: false, code: 'INVALID_PRICE', message: 'Price must be a strictly positive number greater than zero' };
    }
    return { valid: true };
  }
}

module.exports = new UnitConversionService();
