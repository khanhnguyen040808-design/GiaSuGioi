import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../logic.js');

// 1. Fixed weekly dates in a month
{
  const dates = L.getMonthFixedDates('2026-12', [2, 4]);
  assert.equal(dates.length, 10);
  assert.equal(dates[0], '2026-12-01');
  assert.equal(dates[9], '2026-12-31');
}

// 2. Per-month rate locking: changing Jan 2027 rate must NOT change Dec 2026 history
{
  const state = {
    students: [
      { id: 'hs_minh', name: 'Minh', defaultRate: 120000, fixedDays: [1, 5], fixedStart: '19:30', fixedEnd: '21:30', active: true },
    ],
    sessions: [
      { id: L.fixedSessionId('hs_minh', '2026-12-04'), type: 'tutor', date: '2026-12-04', start: '19:30', end: '21:30', studentId: 'hs_minh', status: 'taught', fee: null },
      { id: 'extra_wrong', type: 'tutor', date: '2026-12-05', start: '19:30', end: '21:30', studentId: 'hs_minh', status: 'taught', fee: 0 },
      { id: L.fixedSessionId('hs_minh', '2027-01-04'), type: 'tutor', date: '2027-01-04', start: '19:30', end: '21:30', studentId: 'hs_minh', status: 'taught', fee: null },
    ],
    monthlyRates: {
      '2026-12__hs_minh': { rate: 100000, confirmed: true },
      // 2027-01 NOT confirmed yet -> should flag unconfirmedRateCount = 1 and fallback to defaultRate 120000
    },
    adjustments: {
      '2026-12__hs_minh': { extraSessions: 4, note: 'Trước khi tạo web' },
    },
    payments: {},
  };

  // Dec 2026 uses locked 100k (NOT 120k!), and flags custom 0đ session
  const dec = L.computeMonthSummary(state, '2026-12');
  const decMinh = dec.rows[0];
  assert.equal(decMinh.monthRate, 100000);
  assert.equal(decMinh.rateConfirmed, true);
  assert.equal(dec.unconfirmedRateCount, 0);
  assert.equal(decMinh.customFeeCount, 1); // detects the accidental 0đ session!
  assert.equal(decMinh.taughtCount, 6);    // 2 checked + 4 prior
  assert.equal(decMinh.totalDue, 100000 + 0 + 400000); // 500,000đ

  // Fixing that wrong session back to null restores 600,000đ
  state.sessions[1].fee = null;
  const decFixed = L.computeMonthSummary(state, '2026-12');
  assert.equal(decFixed.rows[0].customFeeCount, 0);
  assert.equal(decFixed.rows[0].totalDue, 600000);

  // Jan 2027 flags unconfirmed rate so tutor is prompted to update/confirm pricing
  const jan = L.computeMonthSummary(state, '2027-01');
  assert.equal(jan.unconfirmedRateCount, 1);
  assert.equal(jan.rows[0].rateConfirmed, false);
  assert.equal(jan.rows[0].monthRate, 120000);
  assert.equal(jan.rows[0].totalDue, 120000);
}

// 3. Conflict detection including expanded fixed schedule
{
  const state = {
    students: [
      { id: 'hs_1', name: 'Bé Minh', defaultRate: 200000, fixedDays: [1], fixedStart: '18:00', fixedEnd: '20:00', active: true },
    ],
    sessions: [
      { id: 'u1', type: 'study', date: '2026-12-14', start: '17:30', end: '19:00', title: 'Giải tích', status: 'scheduled' },
    ],
  };
  const expanded = L.expandSessionsForDates(state, ['2026-12-14']);
  const conflicts = L.findConflicts(expanded);
  assert.equal(conflicts.has('u1'), true);
  assert.equal(conflicts.has(L.fixedSessionId('hs_1', '2026-12-14')), true);
}

// 4. Archived student with fixedDays disappears from months with no history & doesn't inflate scheduledCount
{
  const state = {
    students: [
      { id: 'hs_hoa', name: 'Bé Hoa', defaultRate: 250000, fixedDays: [6], fixedStart: '09:00', fixedEnd: '11:00', active: false },
    ],
    sessions: [],
    payments: {},
    adjustments: {},
    monthlyRates: {},
  };
  const sum = L.computeMonthSummary(state, '2026-12');
  assert.equal(sum.rows.length, 0);
  assert.equal(sum.scheduledCount, 0);
}

console.log('ALL TESTS PASSED (4/4)');
