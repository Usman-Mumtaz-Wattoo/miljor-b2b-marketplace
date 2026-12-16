-- =============================================================================
-- Migration 125: Supplier Reliability Events (Phase R7)
-- Records auditable, idempotent negative reliability events for supplier-
-- initiated cancellations of published Regular and Flash pools.
-- =============================================================================

CREATE TABLE IF NOT EXISTS supplier_reliability_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  supplier_id INT NOT NULL,
  event_type ENUM(
    'PUBLISHED_REGULAR_POOL_CANCELLED',
    'PUBLISHED_FLASH_POOL_CANCELLED'
  ) NOT NULL,
  reference_type ENUM('REGULAR_POOL', 'FLASH_POOL') NOT NULL,
  reference_id INT NOT NULL,
  actor_id INT NULL,
  actor_role VARCHAR(30) NULL,
  previous_status VARCHAR(40) NOT NULL,
  reason TEXT NULL,
  metadata JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uk_supplier_reliability_event_ref (event_type, reference_type, reference_id),
  KEY idx_supplier_reliability_supplier_created (supplier_id, created_at),

  CONSTRAINT fk_supplier_reliability_supplier
    FOREIGN KEY (supplier_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_supplier_reliability_actor
    FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
