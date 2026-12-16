import { nowIso } from '../db.js';

export function createReturnsStore(db) {
  const baseSelect = `
    SELECT rr.*, o.public_id AS order_public_id, o.total_kopecks AS order_total, o.customer_email,
      COALESCE(u.name, '') AS user_name, r.status AS refund_status, r.amount_kopecks AS refund_amount, r.gateway_refund_id
    FROM return_requests rr
    JOIN orders o ON o.id = rr.order_id
    JOIN users u ON u.id = rr.user_id
    LEFT JOIN refunds r ON r.id = rr.refund_id
  `;
  return {
    listByUser(userId) {
      return db.prepare(`${baseSelect} WHERE rr.user_id = :userId ORDER BY rr.created_at DESC, rr.id DESC`).all({ userId });
    },
    listAll({ status = '' } = {}) {
      const rows = db.prepare(`${baseSelect} ORDER BY CASE WHEN rr.status = 'pending' THEN 0 ELSE 1 END, rr.created_at DESC, rr.id DESC`).all();
      return status ? rows.filter((row) => row.status === status) : rows;
    },
    getById(id) {
      return db.prepare(`${baseSelect} WHERE rr.id = :id`).get({ id }) || null;
    },
    getForOrder(orderId) {
      return db.prepare(`${baseSelect} WHERE rr.order_id = :orderId ORDER BY rr.id DESC`).all({ orderId });
    },
    pendingCount() {
      return Number(db.prepare("SELECT COUNT(*) AS c FROM return_requests WHERE status = 'pending'").get().c);
    },
  };
}
