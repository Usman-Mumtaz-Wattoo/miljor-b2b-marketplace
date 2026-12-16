'use strict';
// =============================================================================
// src/controllers/publicSupplierController.js
// MilJor Public Supplier Directory & Public Supplier Profile Controller
// Strictly exposes only public business fields (never NTN, bank, phone, email).
// =============================================================================
const db = require('../config/db');
const unifiedPoolDiscoveryService = require('../services/unifiedPoolDiscoveryService');
const supplierReliabilityService = require('../services/supplierReliabilityService');

class PublicSupplierController {
  // GET /api/v1/suppliers
  async listSuppliers(req, res) {
    try {
      const q = String(req.query?.q || '').trim().toLowerCase();

      // Always enforce verified-only visibility server-side on the public directory.
      // Client query parameters (e.g. verified_only=false) cannot bypass this restriction.
      const conditions = [
        "u.role = 'SUPPLIER'",
        "sp.verification_status = 'VERIFIED'",
        "COALESCE(u.verification_status, '') <> 'BLOCKED'",
        "COALESCE(u.buyer_trust_status, '') <> 'SUSPENDED'"
      ];
      const params = [];
      if (q) {
        conditions.push(
          '(LOWER(COALESCE(u.business_name, u.full_name, \'\')) LIKE ? OR LOWER(COALESCE(sp.business_type, u.business_type, \'\')) LIKE ? OR LOWER(COALESCE(sp.lahore_service_area, u.area, \'\')) LIKE ? OR LOWER(COALESCE(sp.business_description, \'\')) LIKE ?)'
        );
        const like = `%${q}%`;
        params.push(like, like, like, like);
      }

      const sql = `
        SELECT
          u.id AS supplier_id,
          COALESCE(NULLIF(TRIM(u.business_name), ''), u.full_name, 'MilJor Supplier') AS business_name,
          COALESCE(sp.business_type, u.business_type, 'Wholesale Supplier') AS business_type,
          COALESCE(sp.verification_status, 'UNVERIFIED') AS verification_status,
          sp.verification_level,
          sp.business_description,
          COALESCE(NULLIF(TRIM(sp.lahore_service_area), ''), NULLIF(TRIM(u.area), ''), u.city, 'Lahore') AS service_area,
          u.city,
          sp.verified_at,
          u.created_at,
          (
            SELECT COUNT(*)
            FROM supplier_listings sl
            INNER JOIN product_specifications ps ON ps.id = sl.product_spec_id
            WHERE sl.supplier_id = u.id AND sl.status = 'ACTIVE'
          ) AS active_offers_count
        FROM users u
        LEFT JOIN supplier_profiles sp ON sp.supplier_id = u.id
        WHERE ${conditions.join(' AND ')}
      `;

      const [rows] = await db.query(sql, params);

      const poolCountsBySupplier = new Map();
      try {
        const discovery = await unifiedPoolDiscoveryService.list({});
        const allPools = Array.isArray(discovery?.pools) ? discovery.pools : [];
        for (const p of allPools) {
          const sid = Number(p.supplier_id);
          poolCountsBySupplier.set(sid, (poolCountsBySupplier.get(sid) || 0) + 1);
        }
      } catch (poolErr) {
        console.warn('[PublicSupplierController:listSuppliers] pool discovery warning:', poolErr.message);
      }

      const suppliers = rows.map((row) => ({
        ...row,
        active_offers_count: Number(row.active_offers_count || 0),
        active_pools_count: poolCountsBySupplier.get(Number(row.supplier_id)) || 0,
      })).sort((a, b) => {
        const va = a.verification_status === 'VERIFIED' ? 0 : 1;
        const vb = b.verification_status === 'VERIFIED' ? 0 : 1;
        if (va !== vb) return va - vb;
        if (b.active_offers_count !== a.active_offers_count) return b.active_offers_count - a.active_offers_count;
        if (b.active_pools_count !== a.active_pools_count) return b.active_pools_count - a.active_pools_count;
        return String(a.business_name || '').localeCompare(String(b.business_name || ''));
      });

      return res.status(200).json({
        success: true,
        data: { suppliers }
      });
    } catch (err) {
      console.error('[PublicSupplierController:listSuppliers]', err);
      return res.status(500).json({
        success: false,
        error: { code: 'SUPPLIER_DIRECTORY_ERROR', message: 'Unable to load suppliers directory.' }
      });
    }
  }

  // GET /api/v1/suppliers/:id
  async getSupplierProfile(req, res) {
    try {
      const supplierId = Number(req.params.id);
      if (!Number.isInteger(supplierId) || supplierId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_SUPPLIER_ID', message: 'Invalid supplier id.' }
        });
      }

      const [profileRows] = await db.query(
        `
        SELECT
          u.id AS supplier_id,
          COALESCE(NULLIF(TRIM(u.business_name), ''), u.full_name, 'MilJor Supplier') AS business_name,
          COALESCE(sp.business_type, u.business_type, 'Wholesale Supplier') AS business_type,
          COALESCE(sp.verification_status, 'UNVERIFIED') AS verification_status,
          sp.verification_level,
          sp.business_description,
          COALESCE(NULLIF(TRIM(sp.lahore_service_area), ''), NULLIF(TRIM(u.area), ''), u.city, 'Lahore') AS service_area,
          u.city,
          sp.verified_at,
          u.created_at
        FROM users u
        LEFT JOIN supplier_profiles sp ON sp.supplier_id = u.id
        WHERE u.id = ?
          AND u.role = 'SUPPLIER'
          AND sp.verification_status = 'VERIFIED'
          AND COALESCE(u.verification_status, '') <> 'BLOCKED'
          AND COALESCE(u.buyer_trust_status, '') <> 'SUSPENDED'
        LIMIT 1
        `,
        [supplierId]
      );

      const supplier = profileRows[0];
      if (!supplier) {
        return res.status(404).json({
          success: false,
          error: { code: 'SUPPLIER_NOT_FOUND', message: 'Supplier profile not found.' }
        });
      }

      const [catalogRows] = await db.query(
        `
        SELECT
          sl.id AS listing_id,
          sl.listing_code,
          sl.available_stock,
          sl.base_unit_price,
          sl.pricing_unit,
          sl.currency,
          sl.buyer_min_qty,
          sl.supplier_min_qty,
          sl.fulfilment_lead_time_days,
          sl.delivery_zones,
          ps.id AS product_spec_id,
          COALESCE(ps.variant_title, ps.title, 'Wholesale Item') AS title,
          ps.brand,
          ps.is_unbranded,
          ps.variety,
          ps.quality_grade,
          ps.processing_method,
          ps.packaging_type,
          ps.pack_size,
          ps.pack_unit,
          ps.purchasing_unit,
          cf.id AS family_id,
          cf.name AS family_name,
          cc.id AS category_id,
          cc.name AS category_name
        FROM supplier_listings sl
        INNER JOIN product_specifications ps ON ps.id = sl.product_spec_id
        LEFT JOIN catalog_product_families cf ON cf.id = ps.family_id
        LEFT JOIN catalog_categories cc ON cc.id = ps.category_id
        WHERE sl.supplier_id = ? AND sl.status = 'ACTIVE'
        ORDER BY cc.name ASC, cf.name ASC, sl.base_unit_price ASC
        `,
        [supplierId]
      );

      let pools = [];
      let serverTime = null;
      try {
        const discovery = await unifiedPoolDiscoveryService.list({});
        serverTime = discovery?.server_time || discovery?.serverTime || null;
        const allPools = Array.isArray(discovery?.pools) ? discovery.pools : [];
        pools = allPools.filter((p) => Number(p.supplier_id) === supplierId);
      } catch (poolErr) {
        console.warn('[PublicSupplierController:getSupplierProfile] pool discovery warning:', poolErr.message);
      }

      const reliability = await supplierReliabilityService.getSupplierReliabilitySummary(
        supplierId,
        db,
        { includeRecentEvents: false }
      );

      return res.status(200).json({
        success: true,
        data: {
          supplier: {
            ...supplier,
            reliability
          },
          reliability,
          catalog: catalogRows,
          pools,
          serverTime
        }
      });
    } catch (err) {
      console.error('[PublicSupplierController:getSupplierProfile]', err);
      return res.status(500).json({
        success: false,
        error: { code: 'SUPPLIER_PROFILE_ERROR', message: 'Unable to load supplier profile.' }
      });
    }
  }
}

module.exports = new PublicSupplierController();
