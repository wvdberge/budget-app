const express = require('express');
const multer = require('multer');
const { db } = require('../db');
const router = express.Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// ── Parsers ──────────────────────────────────────────────────────────────────

function parseAmount(str) {
  // Dutch format: period as thousands separator, comma as decimal
  // e.g. "1.234,56" or "-100,00" or "100,00"
  if (!str) return NaN;
  const cleaned = str.trim().replace(/\./g, '').replace(',', '.');
  return parseFloat(cleaned);
}

function parseABNAMRO(text) {
  // ABN AMRO TXT/TAB export: tab-separated, no header row
  // Columns: Rekeningnummer, Munteenheid, Transactiedatum (YYYYMMDD),
  //          Beginsaldo, Eindsaldo, Rentedatum, Bedrag, Omschrijving
  const transactions = [];
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

  for (const line of lines) {
    const cols = line.split('\t');
    if (cols.length < 8) continue;

    const rawDate = cols[2].trim();
    if (!/^\d{8}$/.test(rawDate)) continue; // skip header or malformed

    const year  = rawDate.slice(0, 4);
    const month = rawDate.slice(4, 6);
    const day   = rawDate.slice(6, 8);
    const date  = `${year}-${month}-${day}`;

    const amount = parseAmount(cols[6]);
    if (isNaN(amount)) continue;

    // Description: strip SEPA boilerplate, keep meaningful part
    let description = cols[7]?.trim() ?? '';
    // ABN AMRO embeds info as /NAME/value/ — extract the most useful parts
    const nameMatch = description.match(/\/NAME\/([^/]+)/);
    const descMatch = description.match(/\/REMI\/([^/]+)/);
    if (nameMatch || descMatch) {
      description = [nameMatch?.[1], descMatch?.[1]].filter(Boolean).join(' — ');
    }
    description = description.slice(0, 200);

    transactions.push({ date, amount, description: description || 'Import ABN AMRO' });
  }

  return transactions;
}

// Single-quote-aware splitter for ASN's current CSV: commas inside '…' are kept.
function splitAsnCsvLine(line) {
  const out = [];
  let cur = '', inQuote = false;
  for (const ch of line) {
    if (ch === "'") inQuote = !inQuote;
    else if (ch === ',' && !inQuote) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function parseASNBank(text) {
  // Auto-detect: legacy exports were semicolon-separated; current exports are comma-separated.
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  return lines[0].includes(';') ? parseASNBankLegacy(lines) : parseASNBankCurrent(lines);
}

function parseASNBankCurrent(lines) {
  // ASN Bank CSV (2026 format): comma-separated, header row, single-quoted strings.
  // Columns: Datum, Je rekening, Van / naar, Naam, Adres, Postcode, Woonplaats,
  //          Valuta saldo, Saldo voor boeking, Valuta, Bedrag bij / af,
  //          Verwerkingsdatum, Valutadatum, Code, Type, Volgnummer,
  //          Betalingskenmerk, Omschrijving, Afschriftnummer, Categorie
  // Dates DD-MM-YYYY; amounts US-style decimal point (e.g. "-6.02").
  const transactions = [];
  const isHeader = lines[0].toLowerCase().startsWith('datum,');
  const dataLines = isHeader ? lines.slice(1) : lines;

  for (const line of dataLines) {
    const cols = splitAsnCsvLine(line);
    if (cols.length < 18) continue;

    const dateParts = cols[0].trim().split('-');
    if (dateParts.length !== 3) continue;
    const date = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    const amount = parseFloat(cols[10].trim());
    if (isNaN(amount)) continue;

    const counterparty = cols[3]?.trim();
    const rawDesc      = cols[17]?.trim();
    const description  = [counterparty, rawDesc].filter(Boolean).join(' — ').slice(0, 200);

    transactions.push({ date, amount, description: description || 'Import ASN Bank' });
  }

  return transactions;
}

function parseASNBankLegacy(lines) {
  // Pre-2026 ASN Bank CSV: semicolon-separated with header row, dates DD-MM-YYYY,
  // amounts Dutch-format. Kept so older exports still import.
  const transactions = [];
  const firstLine = lines[0].replace(/"/g, '');
  const isHeader = firstLine.toLowerCase().includes('boekingsdatum');
  const dataLines = isHeader ? lines.slice(1) : lines;

  for (const line of dataLines) {
    const cols = line.split(';').map(c => c.replace(/^"|"$/g, '').trim());
    if (cols.length < 18) continue;

    const dateParts = cols[0].split('-');
    if (dateParts.length !== 3) continue;
    const date = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    const amount = parseAmount(cols[10]);
    if (isNaN(amount)) continue;

    const counterparty = cols[3]?.trim();
    const rawDesc      = cols[17]?.trim();
    const description  = [counterparty, rawDesc].filter(Boolean).join(' — ').slice(0, 200);

    transactions.push({ date, amount, description: description || 'Import ASN Bank' });
  }

  return transactions;
}

// Splits a comma-separated file with double-quoted fields into rows of columns.
// Commas and line breaks inside "…" are kept; "" is an escaped quote.
function parseQuotedCsv(text) {
  const rows = [];
  let row = [], cur = '', inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch !== '"') cur += ch;
      else if (text[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = false;
    }
    else if (ch === '"') inQuote = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function describeTradeRepublic(r) {
  const join = (...parts) => parts.filter(Boolean).join(' — ');
  if (r.type.startsWith('CARD_')) {
    const foreign = r.original_amount && r.original_currency
      ? `${Math.abs(parseFloat(r.original_amount)).toFixed(2).replace('.', ',')} ${r.original_currency}`
      : '';
    return join(r.name || r.description, foreign);
  }
  if (r.type.startsWith('TRANSFER_')) {
    return join(r.counterparty_name || r.name, r.counterparty_iban, r.payment_reference);
  }
  if (r.type === 'INTEREST_PAYMENT') return 'Rente (interest payment)';
  if (r.type === 'BENEFITS_SAVEBACK') return join('Saveback', r.name);
  if (r.category === 'TRADING') {
    return join(r.description.startsWith('Savings plan execution') ? 'Savings plan execution' : r.type, r.name);
  }
  return join(r.name, r.description);
}

function parseTradeRepublic(text) {
  // Trade Republic "Transaction export": comma-separated, header row, double-quoted
  // fields, dates YYYY-MM-DD, amounts with a decimal point. Columns are looked up by
  // name. `amount` excludes `fee` and `tax`, so those become rows of their own.
  // Rows without an amount (shares delivered after an IPO) move no cash and are dropped.
  const [header, ...rows] = parseQuotedCsv(text.replace(/^\uFEFF/, ''));
  if (!['date', 'category', 'type', 'amount'].every(c => header?.includes(c))) return [];

  const transactions = [];
  const savebacks = [];
  const buys = [];

  for (const cols of rows) {
    const r = Object.fromEntries(header.map((name, i) => [name, (cols[i] ?? '').trim()]));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue;

    const description = describeTradeRepublic(r).slice(0, 200) || 'Import Trade Republic';
    const parts = [[r.amount, description], [r.fee, `Kosten — ${description}`], [r.tax, `Belasting — ${description}`]];
    parts.forEach(([raw, desc], i) => {
      const amount = Math.round(parseFloat(raw) * 100) / 100;
      if (!amount) return; // empty or zero
      const t = { date: r.date, amount, description: desc.slice(0, 200) };
      transactions.push(t);
      if (i > 0) return;
      if (r.type === 'BENEFITS_SAVEBACK') savebacks.push({ t, symbol: r.symbol });
      if (r.type === 'BUY') buys.push({ t, symbol: r.symbol });
    });
  }

  // Saveback arrives as a credit and is invested by a buy of the same size within days.
  // Together they move no cash, so mark both; the UI leaves them unticked.
  savebacks.forEach(({ t, symbol }, i) => {
    const buy = buys.find(b => {
      const days = (Date.parse(b.t.date) - Date.parse(t.date)) / 86400000;
      return !b.t.savebackPair && b.symbol === symbol && b.t.amount === -t.amount && days >= 0 && days <= 7;
    });
    if (buy) t.savebackPair = buy.t.savebackPair = i + 1;
    else t.savebackUnpaired = true;
  });

  return transactions;
}

const PARSERS = { abnamro: parseABNAMRO, asn: parseASNBank, traderepublic: parseTradeRepublic };

// Flag parsed rows that are already on the account: same amount, at most one day apart.
// Each saved row accounts for one parsed row, so two equal payments on consecutive days
// are not both flagged when only one was saved. Same-day matches go first, and saveback
// rows go last so they cannot claim the match of a real payment.
// A next-day match with a saved row outside the file's own period is only `possible`:
// it may be an equal payment from the previous export, so the UI keeps it ticked.
function flagExisting(transactions, profileId, accountId) {
  const candidates = db.prepare(`
    SELECT id, is_transfer, date, description FROM transactions
    WHERE profile_id = ?
      AND account_id = ?
      AND amount     = ?
      AND date BETWEEN date(?, ?) AND date(?, ?)
    ORDER BY date, id
  `);
  const used = new Set();
  const dates = transactions.map(t => t.date).sort();
  const first = dates[0], last = dates[dates.length - 1];
  const ordered = [...transactions.filter(t => !t.savebackPair), ...transactions.filter(t => t.savebackPair)];
  for (const days of [0, 1]) {
    for (const t of ordered) {
      if (t.existing) continue;
      const match = candidates
        .all(profileId, accountId, t.amount, t.date, `-${days} day`, t.date, `+${days} day`)
        .find(m => !used.has(m.id));
      if (!match) continue;
      used.add(match.id);
      t.existing = {
        id: match.id,
        isTransferLeg: !!match.is_transfer,
        date: match.date,
        description: match.description,
        possible: match.date < first || match.date > last,
      };
    }
  }

  // If only one half of a saveback pair was saved, the other half is needed to balance it.
  for (const t of transactions) {
    if (!t.savebackPair || t.existing) continue;
    if (transactions.some(o => o.savebackPair === t.savebackPair && o.existing && !o.existing.possible)) delete t.savebackPair;
  }
}

// ── Routes ───────────────────────────────────────────────────────────────────

// POST /api/import/parse
// Parse a CSV/TAB file and return transactions (preview, not yet saved).
// When profileId+accountId are provided, flag rows that already exist on the
// target account (see flagExisting) so the UI can pre-deselect duplicates.
router.post('/parse', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file required' });
  const { bank, profileId, accountId } = req.body;
  if (!Object.hasOwn(PARSERS, bank ?? '')) {
    return res.status(400).json({ error: `bank must be one of: ${Object.keys(PARSERS).join(', ')}` });
  }

  const text = req.file.buffer.toString('utf-8');
  const transactions = PARSERS[bank](text);

  if (profileId && accountId) flagExisting(transactions, profileId, accountId);

  res.json({ transactions, count: transactions.length });
});

// POST /api/import/save
// Save parsed transactions to the database.
// Rows with `categoryId` become regular transactions.
// Rows with `transferAccountId` create two linked transfer legs.
router.post('/save', (req, res) => {
  const { profileId, accountId, transactions } = req.body;
  if (!profileId || !accountId || !Array.isArray(transactions)) {
    return res.status(400).json({ error: 'profileId, accountId and transactions required' });
  }

  const account = db.prepare('SELECT id, name FROM accounts WHERE id = ? AND profile_id = ?').get(accountId, profileId);
  if (!account) return res.status(403).json({ error: 'account does not belong to profile' });

  const insertCategorized = db.prepare(`
    INSERT INTO transactions (profile_id, account_id, category_id, date, amount, description, is_recurring)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `);

  const insertTransferLeg = db.prepare(`
    INSERT INTO transactions (profile_id, account_id, date, amount, description, is_transfer)
    VALUES (?, ?, ?, ?, ?, 1)
  `);

  const linkPeer = db.prepare('UPDATE transactions SET transfer_peer_id = ? WHERE id = ?');

  const validAccount = db.prepare('SELECT name FROM accounts WHERE id = ? AND profile_id = ?');

  let saved = 0;
  const insertMany = db.transaction(() => {
    for (const t of transactions) {
      if (!t.date || t.amount === undefined) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;

      if (t.transferAccountId) {
        if (Number(t.transferAccountId) === Number(accountId)) continue;
        const peer = validAccount.get(t.transferAccountId, profileId);
        if (!peer) continue;

        const fromId = insertTransferLeg.run(
          profileId, accountId, t.date, t.amount, t.description ?? ''
        ).lastInsertRowid;
        const toId = insertTransferLeg.run(
          profileId, t.transferAccountId, t.date, -t.amount, `Overboeking van ${account.name}`
        ).lastInsertRowid;
        linkPeer.run(toId, fromId);
        linkPeer.run(fromId, toId);
        saved++;
      } else {
        insertCategorized.run(profileId, accountId, t.categoryId ?? null, t.date, t.amount, t.description ?? '');
        saved++;
      }
    }
  });
  insertMany();

  res.json({ saved });
});

module.exports = router;
