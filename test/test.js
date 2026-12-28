// API test script — run with: node test/test.js
// Requires server to be running on PORT (default 3000)

const BASE = `http://localhost:${process.env.PORT || 3000}`;
let passed = 0;
let failed = 0;

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

function assert(label, condition, actual) {
  if (condition) {
    console.log(`  ✅ ${label}`);
    passed++;
  } else {
    console.error(`  ❌ ${label} — got: ${JSON.stringify(actual)}`);
    failed++;
  }
}

async function run() {
  console.log(`\nBudget API tests — ${BASE}\n`);

  // ── Profiles ──────────────────────────────────────────────────────────────
  console.log('Profiles');

  let r = await req('GET', '/api/profiles');
  assert('GET /api/profiles returns array', Array.isArray(r.data), r.data);

  r = await req('POST', '/api/profiles', { name: '__test_profile__' });
  assert('POST /api/profiles creates profile', r.status === 201 && r.data.id, r.data);
  const profileId = r.data.id;

  r = await req('POST', '/api/profiles', { name: '__test_profile__' });
  assert('POST /api/profiles duplicate returns 409', r.status === 409, r.data);

  r = await req('PUT', `/api/profiles/${profileId}`, { name: '__test_profile_renamed__' });
  assert('PUT /api/profiles/:id renames', r.status === 200 && r.data.name === '__test_profile_renamed__', r.data);

  // ── Accounts ──────────────────────────────────────────────────────────────
  console.log('\nAccounts');

  r = await req('GET', `/api/accounts?profileId=${profileId}`);
  assert('GET /api/accounts returns array', Array.isArray(r.data), r.data);

  r = await req('POST', '/api/accounts', { profileId, name: 'Test Rekening' });
  assert('POST /api/accounts creates account', r.status === 201 && r.data.id, r.data);
  const accountId = r.data.id;

  r = await req('PUT', `/api/accounts/${accountId}`, { name: 'Test Rekening 2' });
  assert('PUT /api/accounts/:id renames', r.status === 200, r.data);

  // ── Groups ────────────────────────────────────────────────────────────────
  console.log('\nCategory groups');

  r = await req('POST', '/api/groups', { profileId, name: 'Vaste Lasten' });
  assert('POST /api/groups creates group', r.status === 201 && r.data.id, r.data);
  const groupId = r.data.id;

  r = await req('GET', `/api/groups?profileId=${profileId}`);
  assert('GET /api/groups returns array', Array.isArray(r.data) && r.data.length > 0, r.data);

  r = await req('PUT', `/api/groups/${groupId}`, { name: 'Vaste Lasten 2' });
  assert('PUT /api/groups/:id renames', r.status === 200, r.data);

  // ── Categories ────────────────────────────────────────────────────────────
  console.log('\nCategories');

  r = await req('POST', '/api/categories', { profileId, groupId, name: 'Huur', monthly_target: 800 });
  assert('POST /api/categories creates category', r.status === 201 && r.data.id, r.data);
  const categoryId = r.data.id;

  r = await req('GET', `/api/categories?profileId=${profileId}`);
  assert('GET /api/categories returns array', Array.isArray(r.data) && r.data.length > 0, r.data);

  r = await req('PUT', `/api/categories/${categoryId}`, { name: 'Huur', monthly_target: 900 });
  assert('PUT /api/categories/:id updates', r.status === 200 && r.data.monthly_target === 900, r.data);

  // ── Budget ────────────────────────────────────────────────────────────────
  console.log('\nBudget');
  const month = '2026-01';

  r = await req('GET', `/api/budget/${profileId}/${month}`);
  assert('GET /api/budget returns groups', r.status === 200 && Array.isArray(r.data.groups), r.data);

  r = await req('PUT', `/api/budget/${profileId}/${month}/${categoryId}`, { target: 750 });
  assert('PUT /api/budget sets target', r.status === 200 && r.data.target === 750, r.data);

  // Verify rollover: add a transaction and check next month
  r = await req('POST', '/api/transactions', {
    profileId, accountId, categoryId,
    date: '2026-01-15', amount: -200, description: 'Test uitgave',
  });
  assert('POST /api/transactions creates transaction', r.status === 201, r.data);
  const txId = r.data.id;

  r = await req('GET', `/api/budget/${profileId}/2026-02`);
  assert('Rollover carries forward to next month', r.status === 200, r.data);
  const cat = r.data.groups.flatMap(g => g.categories).find(c => c.id === categoryId);
  // Available jan = 750 - 200 = 550 → rollover in feb
  assert('Rollover value is correct (550)', cat && Math.abs(cat.rollover - 550) < 0.01, cat);

  // ── Transactions ──────────────────────────────────────────────────────────
  console.log('\nTransactions');

  r = await req('GET', `/api/transactions?profileId=${profileId}&month=2026-01`);
  assert('GET /api/transactions returns array', Array.isArray(r.data) && r.data.length > 0, r.data);

  r = await req('PUT', `/api/transactions/${txId}`, {
    accountId, categoryId, date: '2026-01-16', amount: -250, description: 'Bijgewerkt',
  });
  assert('PUT /api/transactions/:id updates', r.status === 200 && r.data.amount === -250, r.data);

  // ── Copy targets ──────────────────────────────────────────────────────────
  console.log('\nBudget helpers');

  r = await req('POST', `/api/budget/${profileId}/2026-02/copy-targets`);
  assert('copy-targets copies from previous month', r.status === 200 && r.data.copied >= 0, r.data);

  // ── Recurring ─────────────────────────────────────────────────────────────
  r = await req('POST', '/api/transactions', {
    profileId, accountId, categoryId,
    date: '2026-01-01', amount: -50, description: 'Netflix', is_recurring: true,
  });
  assert('Create recurring transaction', r.status === 201 && r.data.is_recurring === 1, r.data);

  r = await req('POST', `/api/budget/${profileId}/2026-02/apply-recurring`);
  assert('apply-recurring copies recurring transactions', r.status === 200 && r.data.created >= 1, r.data);

  // Idempotent — running again should create 0 more
  r = await req('POST', `/api/budget/${profileId}/2026-02/apply-recurring`);
  assert('apply-recurring is idempotent (0 on second call)', r.status === 200 && r.data.created === 0, r.data);

  // ── Overview ──────────────────────────────────────────────────────────────
  console.log('\nOverview');

  r = await req('POST', '/api/categories', { profileId, groupId, name: 'Salaris', is_income: true });
  const incomeCategoryId = r.data.id;
  await req('POST', '/api/transactions', { profileId, accountId, categoryId: incomeCategoryId, date: '2026-02-25', amount: 1000 });
  await req('POST', '/api/transactions', { profileId, accountId, categoryId, date: '2026-02-10', amount: 30, description: 'Terugbetaling' });
  await req('POST', '/api/transactions', { profileId, accountId, date: '2026-02-12', amount: -20, description: 'Onbekend' });

  r = await req('GET', `/api/overview?profileId=${profileId}&from=2025-11&to=2026-02`);
  assert('GET /api/overview returns groups', r.status === 200 && Array.isArray(r.data.groups), r.data);
  assert('Overview clamps from to the first month with data', r.data.from === '2026-01' && r.data.to === '2026-02', r.data);
  const huur = r.data.groups.flatMap(g => g.categories).find(c => c.id === categoryId);
  // Jan: 250 + 50 Netflix; Feb: 50 recurring Netflix − 30 refund
  assert('Overview spending is net per month', huur && Math.abs(huur.months['2026-01'] - 300) < 0.01 && Math.abs(huur.months['2026-02'] - 20) < 0.01, huur);
  assert('Overview leaves income categories out of groups', !r.data.groups.flatMap(g => g.categories).some(c => c.id === incomeCategoryId), r.data.groups);
  assert('Overview sums income per month', Math.abs((r.data.income['2026-02'] ?? 0) - 1000) < 0.01, r.data.income);
  assert('Overview reports uncategorized separately', r.data.uncategorized.count === 1 && Math.abs(r.data.uncategorized.months['2026-02'] - 20) < 0.01, r.data.uncategorized);

  r = await req('GET', `/api/overview?profileId=${profileId}&from=2026-03&to=2026-02`);
  assert('Overview with from after to returns 400', r.status === 400, r.data);

  r = await req('GET', `/api/transactions?profileId=${profileId}&from=2026-01&to=2026-02&categoryId=${categoryId}`);
  assert('Transactions filter by period', Array.isArray(r.data) && r.data.length === 4, r.data);

  r = await req('GET', `/api/transactions?profileId=${profileId}&from=2026-01&to=2026-02&categoryId=none`);
  assert('Transactions filter on uncategorized', Array.isArray(r.data) && r.data.length === 1 && r.data[0].category_id === null, r.data);

  // ── Import: Trade Republic ────────────────────────────────────────────────
  console.log('\nImport: Trade Republic');

  r = await req('POST', '/api/accounts', { profileId, name: 'TR test' });
  const trAccountId = r.data.id;
  const trHeader = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id,counterparty_name,counterparty_iban,payment_reference,mcc_code'.split(',');
  const trCsv = rows => [trHeader, ...rows.map(o => trHeader.map(h => o[h] ?? ''))]
    .map(cols => cols.map(c => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n');
  const parseTR = async rows => {
    const form = new FormData();
    form.append('bank', 'traderepublic');
    form.append('file', new Blob([trCsv(rows)]), 'tr.csv');
    form.append('profileId', profileId);
    form.append('accountId', trAccountId);
    const res = await fetch(`${BASE}/api/import/parse`, { method: 'POST', body: form });
    return { status: res.status, data: await res.json() };
  };
  const toll = date => ({ date, category: 'CASH', type: 'CARD_TRANSACTION', name: 'Tol "Noord", brug', amount: '-2.000000' });
  const trRows = [
    { date: '2026-02-01', category: 'CASH', type: 'BENEFITS_SAVEBACK', name: 'Fonds', symbol: 'X1', amount: '15.000000' },
    { date: '2026-02-02', category: 'TRADING', type: 'BUY', name: 'Fonds', symbol: 'X1', amount: '-15.00', description: 'Savings plan execution X1' },
    { date: '2026-02-02', category: 'TRADING', type: 'BUY', name: 'Fonds', symbol: 'X1', amount: '-50.00', description: 'Savings plan execution X1' },
    { date: '2026-02-03', category: 'CASH', type: 'IPO_SUBSCRIPTION', name: 'Aandeel', amount: '-100.000000', fee: '-1.00' },
    { date: '2026-02-04', category: 'TRADING', type: 'BUY', name: 'Aandeel', shares: '3', amount: '' },
    { date: '2026-02-05', category: 'CASH', type: 'CARD_TRANSACTION_INTERNATIONAL', name: 'WINKEL', amount: '-110.320000', original_amount: '-120.87', original_currency: 'USD' },
    toll('2026-02-07'), toll('2026-02-08'),
  ];

  r = await parseTR(trRows);
  const tr = r.data.transactions ?? [];
  assert('TR parse: fee gets its own row, row without amount is dropped', r.status === 200 && tr.length === 8 && tr.some(t => t.amount === -1 && t.description.startsWith('Kosten')), r.data);
  assert('TR parse: quoted commas and quotes survive', tr.some(t => t.description === 'Tol "Noord", brug'), tr);
  assert('TR parse: foreign amount in description', tr.some(t => t.amount === -110.32 && t.description === 'WINKEL — 120,87 USD'), tr);
  assert('TR parse: only the saveback credit and its buy are paired', tr.filter(t => t.savebackPair).map(t => t.amount).join() === '15,-15', tr);

  await req('POST', '/api/import/save', { profileId, accountId: trAccountId, transactions: [
    { date: '2026-02-07', amount: -2, description: 'Tol' },
    { date: '2026-02-01', amount: 15, description: 'Saveback' },
  ] });
  r = await parseTR(trRows);
  const tolls = r.data.transactions.filter(t => t.amount === -2);
  assert('Duplicate check: one saved row flags one parsed row', !!tolls[0].existing && !tolls[1].existing, tolls);
  r = await parseTR([toll('2026-02-08')]);
  assert('Duplicate check: neighbour outside the file period is only a possible duplicate', r.data.transactions[0].existing?.possible === true && r.data.transactions[0].existing.date === '2026-02-07', r.data);
  r = await parseTR([trRows[0]]);
  assert('TR parse: saveback without its buy is labelled', r.data.transactions[0].savebackUnpaired === true && !r.data.transactions[0].savebackPair, r.data);
  await req('POST', '/api/import/save', { profileId, accountId: trAccountId, transactions: [{ date: '2026-03-02', amount: -15, description: 'Winkel' }] });
  r = await parseTR([
    { ...trRows[0], date: '2026-03-01' }, { ...trRows[1], date: '2026-03-02' },
    { ...toll('2026-03-02'), amount: '-15.00', name: 'Winkel' },
  ]);
  assert('Duplicate check: saveback buy does not claim a real payment', !r.data.transactions[1].existing && !!r.data.transactions[2].existing, r.data);
  r = await parseTR(trRows);
  assert('TR parse: buy stays selectable when only the saveback credit was saved', !r.data.transactions.find(t => t.amount === -15).savebackPair, r.data);

  // ── Error cases ───────────────────────────────────────────────────────────
  console.log('\nError cases');

  r = await req('GET', '/api/budget/99999/2026-01');
  assert('Budget for unknown profile returns empty groups', r.status === 200, r.data);

  r = await req('DELETE', `/api/transactions/${txId}`);
  assert('DELETE /api/transactions/:id', r.status === 204, r.status);

  r = await req('DELETE', `/api/transactions/${txId}`);
  assert('DELETE non-existent transaction returns 404', r.status === 404, r.data);

  r = await req('GET', `/api/budget/${profileId}/2026-99`);
  assert('Invalid month returns 400', r.status === 400, r.data);

  // ── Cleanup ───────────────────────────────────────────────────────────────
  console.log('\nCleanup');

  r = await req('DELETE', `/api/profiles/${profileId}`);
  assert('DELETE /api/profiles/:id (cascades)', r.status === 204, r.status);

  r = await req('GET', `/api/accounts?profileId=${profileId}`);
  assert('Accounts gone after profile delete', Array.isArray(r.data) && r.data.length === 0, r.data);

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(40)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch(e => { console.error(e); process.exit(1); });
