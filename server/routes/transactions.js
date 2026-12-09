const express = require('express');
const { db } = require('../db');
const router = express.Router();

// GET /api/transactions?profileId=&month=YYYY-MM&from=YYYY-MM&to=YYYY-MM&all=1&accountId=&categoryId=
// accountId takes precedence over all=1, then from/to, then month;
// when accountId is set, all months are returned.
// categoryId is additive: it combines with whichever of account/period/month applies.
// categoryId=none selects uncategorized spending (no transfers or adjustments).
router.get('/', (req, res) => {
  const { profileId, month, from, to, all, accountId, categoryId } = req.query;
  if (!profileId) return res.status(400).json({ error: 'profileId required' });

  let q = `
    SELECT t.*, a.name as account_name, c.name as category_name
    FROM transactions t
    LEFT JOIN accounts a ON a.id = t.account_id
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.profile_id = ?
  `;
  const params = [profileId];

  if (accountId) {
    q += ' AND t.account_id = ?';
    params.push(accountId);
  } else if (all) {
    // every month: no date filter
  } else if (from && to) {
    if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to)) return res.status(400).json({ error: 'from and to must be YYYY-MM' });
    q += ' AND substr(t.date,1,7) BETWEEN ? AND ?';
    params.push(from, to);
  } else if (month) {
    if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });
    q += ' AND substr(t.date,1,7) = ?';
    params.push(month);
  }

  if (categoryId === 'none') {
    q += ' AND t.category_id IS NULL AND t.is_transfer = 0 AND t.is_adjustment = 0';
  } else if (categoryId) {
    q += ' AND t.category_id = ?';
    params.push(categoryId);
  }

  q += ' ORDER BY t.date DESC, t.id DESC';
  res.json(db.prepare(q).all(...params));
});

// POST /api/transactions
router.post('/', (req, res) => {
  const { profileId, accountId, categoryId, date, amount, description, is_recurring, recurring_frequency } = req.body;
  if (!profileId || !accountId || !date || amount === undefined) {
    return res.status(400).json({ error: 'profileId, accountId, date and amount required' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });

  const info = db.prepare(`
    INSERT INTO transactions (profile_id, account_id, category_id, date, amount, description, is_recurring, recurring_frequency)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(profileId, accountId, categoryId ?? null, date, amount, description ?? '', is_recurring ? 1 : 0, recurring_frequency ?? 'monthly');

  res.status(201).json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(info.lastInsertRowid));
});

// PUT /api/transactions/:id
router.put('/:id', (req, res) => {
  const { accountId, categoryId, date, amount, description, is_recurring, recurring_frequency } = req.body;
  if (!accountId || !date || amount === undefined) {
    return res.status(400).json({ error: 'accountId, date and amount required' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });

  const info = db.prepare(`
    UPDATE transactions
    SET account_id = ?, category_id = ?, date = ?, amount = ?, description = ?, is_recurring = ?, recurring_frequency = ?
    WHERE id = ?
  `).run(accountId, categoryId ?? null, date, amount, description ?? '', is_recurring ? 1 : 0, recurring_frequency ?? 'monthly', req.params.id);

  if (info.changes === 0) return res.status(404).json({ error: 'not found' });
  res.json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id));
});

// POST /api/transactions/adjustment
// Signed delta to bring an account balance to where it should be on a given date.
// Excluded from budget/income totals.
router.post('/adjustment', (req, res) => {
  const { profileId, accountId, date, amount, description } = req.body;
  if (!profileId || !accountId || !date || amount === undefined) {
    return res.status(400).json({ error: 'profileId, accountId, date and amount required' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  const numeric = parseFloat(amount);
  if (isNaN(numeric)) return res.status(400).json({ error: 'amount must be a number' });

  const account = db.prepare('SELECT id FROM accounts WHERE id = ? AND profile_id = ?').get(accountId, profileId);
  if (!account) return res.status(403).json({ error: 'account does not belong to profile' });

  const info = db.prepare(`
    INSERT INTO transactions (profile_id, account_id, category_id, date, amount, description, is_adjustment)
    VALUES (?, ?, NULL, ?, ?, ?, 1)
  `).run(profileId, accountId, date, numeric, description?.trim() || 'Saldo-aanpassing');

  res.status(201).json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(info.lastInsertRowid));
});

// DELETE /api/transactions/:id
router.delete('/:id', (req, res) => {
  const tx = db.prepare('SELECT is_transfer, transfer_peer_id FROM transactions WHERE id = ?').get(req.params.id);
  if (!tx) return res.status(404).json({ error: 'not found' });
  if (tx.is_transfer && tx.transfer_peer_id) {
    db.prepare('DELETE FROM transactions WHERE id = ?').run(tx.transfer_peer_id);
  }
  db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
  res.status(204).end();
});

module.exports = router;
