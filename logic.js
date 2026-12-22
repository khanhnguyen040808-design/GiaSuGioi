(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.TutorLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SESSION_STATUS = {
    scheduled: { label: 'Chưa học', billable: false },
    taught: { label: 'Đã dạy', billable: true },
    makeup: { label: 'Đã dạy bù', billable: true },
    absent: { label: 'Đã nghỉ', billable: false },
  };

  const DAY_SHORT = ['', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatDateYMD(year, month, day) {
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  function parseDateYMD(ymd) {
    if (typeof ymd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return { year: y, month: m, day: d };
  }

  function todayYMD(now) {
    const d = now instanceof Date ? now : new Date();
    return formatDateYMD(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function addDaysYMD(ymd, deltaDays) {
    const p = parseDateYMD(ymd);
    if (!p) return null;
    const dt = new Date(p.year, p.month - 1, p.day + deltaDays);
    return formatDateYMD(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
  }

  function getIsoWeekday(ymd) {
    const p = parseDateYMD(ymd);
    if (!p) return null;
    const day = new Date(p.year, p.month - 1, p.day).getDay();
    return day === 0 ? 7 : day;
  }

  function getWeekStartMonday(ymd) {
    const wd = getIsoWeekday(ymd);
    if (!wd) return null;
    return addDaysYMD(ymd, -(wd - 1));
  }

  function parseTimeMinutes(hhmm) {
    if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
    const [h, m] = hhmm.split(':').map(Number);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function formatVND(amount) {
    const n = Math.round(Number(amount) || 0);
    return n.toLocaleString('vi-VN') + 'đ';
  }

  function formatDateVN(ymd) {
    const p = parseDateYMD(ymd);
    if (!p) return ymd || '';
    return `${pad2(p.day)}/${pad2(p.month)}`;
  }

  function genId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function fixedSessionId(studentId, date) {
    return `fix_${studentId}_${date}`;
  }

  function courseSessionId(courseId, date) {
    return `mon_${courseId}_${date}`;
  }

  function monthStudentKey(monthKey, studentId) {
    return `${monthKey}__${studentId}`;
  }

  function normalizeFixedDays(days) {
    const arr = Array.isArray(days) ? days : [];
    const uniq = Array.from(new Set(arr.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)));
    uniq.sort((a, b) => a - b);
    return uniq;
  }

  // Resolves a student's unit rate for a specific YYYY-MM month.
  // Returns { rate, confirmed } so new months prompt the tutor to confirm/update pricing
  // without retroactively changing past months' totals.
  function resolveStudentMonthRate(state, student, monthKey) {
    const monthlyRates = state?.monthlyRates || {};
    const entry = monthlyRates[monthStudentKey(monthKey, student.id)];
    if (entry && Number.isFinite(Number(entry.rate)) && Number(entry.rate) >= 0) {
      return {
        rate: Math.round(Number(entry.rate)),
        confirmed: entry.confirmed !== false,
      };
    }
    return {
      rate: Math.max(0, Math.round(Number(student?.defaultRate) || 0)),
      confirmed: false,
    };
  }

  function validateStudent(input) {
    const name = String(input?.name || '').trim();
    const rate = Math.round(Number(input?.defaultRate));
    if (!name) return { ok: false, error: 'Vui lòng nhập tên học sinh.' };
    if (!Number.isFinite(rate) || rate < 0) {
      return { ok: false, error: 'Đơn giá mỗi buổi phải là số không âm.' };
    }

    const fixedDays = normalizeFixedDays(input?.fixedDays);
    const fixedStart = String(input?.fixedStart || '18:00').trim();
    const fixedEnd = String(input?.fixedEnd || '20:00').trim();
    if (fixedDays.length > 0) {
      const sMin = parseTimeMinutes(fixedStart);
      const eMin = parseTimeMinutes(fixedEnd);
      if (sMin === null || eMin === null || eMin <= sMin) {
        return { ok: false, error: 'Giờ dạy cố định không hợp lệ (giờ kết thúc phải sau giờ bắt đầu).' };
      }
    }

    return {
      ok: true,
      value: {
        id: input.id || genId('hs'),
        name,
        subject: String(input?.subject || '').trim(),
        defaultRate: rate,
        parentInfo: String(input?.parentInfo || '').trim(),
        fixedDays,
        fixedStart,
        fixedEnd,
        active: input?.active !== false,
      },
    };
  }

  function validateCourse(input) {
    const name = String(input?.name || '').trim();
    if (!name) return { ok: false, error: 'Vui lòng nhập tên môn học.' };
    const weekdays = normalizeFixedDays(input?.weekdays);
    if (weekdays.length === 0) return { ok: false, error: 'Hãy chọn ít nhất 1 thứ học trong tuần.' };
    const start = String(input?.start || '').trim();
    const end = String(input?.end || '').trim();
    const sMin = parseTimeMinutes(start);
    const eMin = parseTimeMinutes(end);
    if (sMin === null || eMin === null || eMin <= sMin) {
      return { ok: false, error: 'Giờ học không hợp lệ (giờ kết thúc phải sau giờ bắt đầu).' };
    }
    const startDate = String(input?.startDate || '').trim();
    const endDate = String(input?.endDate || '').trim();
    if (startDate && !parseDateYMD(startDate)) return { ok: false, error: 'Ngày bắt đầu học kỳ không hợp lệ.' };
    if (endDate && !parseDateYMD(endDate)) return { ok: false, error: 'Ngày kết thúc học kỳ không hợp lệ.' };
    if (startDate && endDate && endDate < startDate) {
      return { ok: false, error: 'Ngày kết thúc phải từ ngày bắt đầu trở đi.' };
    }
    return {
      ok: true,
      value: {
        id: input.id || genId('mon'),
        name,
        weekdays,
        start,
        end,
        startDate,
        endDate,
        note: String(input?.note || '').trim(),
        active: input?.active !== false,
      },
    };
  }

  function validateSession(input) {
    const type = input?.type === 'study' ? 'study' : 'tutor';
    const date = String(input?.date || '').trim();
    const start = String(input?.start || '').trim();
    const end = String(input?.end || '').trim();
    if (!parseDateYMD(date)) return { ok: false, error: 'Ngày không hợp lệ (YYYY-MM-DD).' };
    const sMin = parseTimeMinutes(start);
    const eMin = parseTimeMinutes(end);
    if (sMin === null || eMin === null) return { ok: false, error: 'Giờ bắt đầu/kết thúc không hợp lệ.' };
    if (eMin <= sMin) return { ok: false, error: 'Giờ kết thúc phải sau giờ bắt đầu.' };

    const title = String(input?.title || '').trim();
    if (type === 'study' && !title) return { ok: false, error: 'Vui lòng nhập tên môn học.' };
    if (type === 'tutor' && !input?.studentId) {
      return { ok: false, error: 'Vui lòng chọn học sinh cho buổi dạy.' };
    }

    const status = SESSION_STATUS[input?.status] ? input.status : 'scheduled';

    const feeRaw = input?.fee;
    let fee = null;
    if (type === 'tutor' && feeRaw !== '' && feeRaw !== null && feeRaw !== undefined) {
      const parsed = Math.round(Number(feeRaw));
      if (!Number.isFinite(parsed) || parsed < 0) {
        return { ok: false, error: 'Học phí buổi dạy phải là số không âm.' };
      }
      fee = parsed;
    }

    return {
      ok: true,
      value: {
        id: input.id || genId('lich'),
        type,
        date,
        start,
        end,
        title,
        studentId: type === 'tutor' ? String(input.studentId) : '',
        courseId: type === 'study' && input?.courseId ? String(input.courseId) : '',
        status,
        fee,
        note: String(input?.note || '').trim(),
      },
    };
  }

  function generateRecurringSessions(template, weekdays, startDate, endDate) {
    if (!parseDateYMD(startDate) || !parseDateYMD(endDate)) {
      return { ok: false, error: 'Khoảng ngày lặp không hợp lệ.' };
    }
    if (endDate < startDate) {
      return { ok: false, error: 'Ngày kết thúc phải từ ngày bắt đầu trở đi.' };
    }
    const daySet = new Set(normalizeFixedDays(weekdays));
    if (daySet.size === 0) {
      return { ok: false, error: 'Hãy chọn ít nhất 1 thứ trong tuần.' };
    }

    const results = [];
    let cur = startDate;
    let guard = 0;
    while (cur && cur <= endDate && guard < 366) {
      if (daySet.has(getIsoWeekday(cur))) {
        const v = validateSession({ ...template, id: undefined, date: cur });
        if (!v.ok) return v;
        results.push(v.value);
      }
      cur = addDaysYMD(cur, 1);
      guard += 1;
    }
    if (results.length === 0) {
      return { ok: false, error: 'Không có ngày nào khớp các thứ bạn chọn trong khoảng này.' };
    }
    return { ok: true, sessions: results };
  }

  function getMonthFixedDates(monthKey, fixedDays) {
    if (typeof monthKey !== 'string' || !/^\d{4}-\d{2}$/.test(monthKey)) return [];
    const daySet = new Set(normalizeFixedDays(fixedDays));
    if (daySet.size === 0) return [];
    const [year, month] = monthKey.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();
    const out = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = formatDateYMD(year, month, d);
      if (daySet.has(getIsoWeekday(ymd))) out.push(ymd);
    }
    return out;
  }

  function expandSessionsForDates(state, dates) {
    const dateSet = new Set(dates || []);
    const explicit = (state?.sessions || []).filter((s) => dateSet.has(s.date));
    const existingTutorKeys = new Set(
      explicit
        .filter((s) => s.type === 'tutor')
        .map((s) => `${s.studentId}__${s.date}`)
    );
    const existingIds = new Set(explicit.map((s) => s.id));

    const out = explicit.slice();
    for (const st of state?.students || []) {
      if (!st.active) continue;
      const daySet = new Set(normalizeFixedDays(st.fixedDays));
      if (daySet.size === 0) continue;
      for (const date of dateSet) {
        if (!daySet.has(getIsoWeekday(date))) continue;
        if (existingTutorKeys.has(`${st.id}__${date}`)) continue;
        out.push({
          id: fixedSessionId(st.id, date),
          type: 'tutor',
          date,
          start: st.fixedStart || '18:00',
          end: st.fixedEnd || '20:00',
          title: st.name,
          studentId: st.id,
          status: 'scheduled',
          fee: null,
          note: '',
          isVirtualFixed: true,
        });
      }
    }

    for (const c of state?.courses || []) {
      if (c.active === false) continue;
      const daySet = new Set(normalizeFixedDays(c.weekdays));
      if (daySet.size === 0) continue;
      for (const date of dateSet) {
        if (c.startDate && date < c.startDate) continue;
        if (c.endDate && date > c.endDate) continue;
        if (!daySet.has(getIsoWeekday(date))) continue;
        const cid = courseSessionId(c.id, date);
        if (existingIds.has(cid)) continue;
        out.push({
          id: cid,
          type: 'study',
          date,
          start: c.start || '07:00',
          end: c.end || '09:00',
          title: c.name,
          studentId: '',
          courseId: c.id,
          status: 'scheduled',
          fee: null,
          note: c.note || '',
          isVirtualCourse: true,
        });
      }
    }

    out.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    return out;
  }

  // Removes legacy disconnected study sessions matching a title (case-insensitive)
  // when converting that subject into a unified fixed course.
  function removeLegacyStudyByTitle(sessions, title) {
    const target = String(title || '').trim().toLowerCase();
    if (!target) return (sessions || []).slice();
    return (sessions || []).filter((s) => {
      if (s.type !== 'study' || s.courseId) return true;
      return String(s.title || '').trim().toLowerCase() !== target;
    });
  }

  function getStudentMonthSlots(state, student, monthKey) {
    // Archived students should not generate new virtual fixed slots (only keep real saved history).
    const fixedDates = student.active === false ? [] : getMonthFixedDates(monthKey, student.fixedDays);
    const fixedSet = new Set(fixedDates);
    const monthSessions = (state?.sessions || [])
      .filter((s) => s.type === 'tutor' && s.studentId === student.id && typeof s.date === 'string' && s.date.startsWith(monthKey + '-'))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));

    const byDate = new Map();
    for (const s of monthSessions) {
      if (!byDate.has(s.date)) byDate.set(s.date, []);
      byDate.get(s.date).push(s);
    }

    const slots = [];
    for (const date of fixedDates) {
      const list = byDate.get(date);
      if (list && list.length > 0) {
        for (const s of list) {
          slots.push({ ...s, isFixed: true, weekdayLabel: DAY_SHORT[getIsoWeekday(date)] });
        }
      } else {
        slots.push({
          id: fixedSessionId(student.id, date),
          type: 'tutor',
          date,
          start: student.fixedStart || '18:00',
          end: student.fixedEnd || '20:00',
          title: student.name,
          studentId: student.id,
          status: 'scheduled',
          fee: null,
          note: '',
          isFixed: true,
          isVirtualFixed: true,
          weekdayLabel: DAY_SHORT[getIsoWeekday(date)],
        });
      }
    }

    for (const s of monthSessions) {
      if (!fixedSet.has(s.date)) {
        slots.push({ ...s, isFixed: false, weekdayLabel: DAY_SHORT[getIsoWeekday(s.date)] });
      }
    }

    slots.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    return slots;
  }

  function nextAttendanceStatus(currentStatus) {
    if (currentStatus === 'scheduled') return 'taught';
    if (currentStatus === 'taught' || currentStatus === 'makeup') return 'absent';
    return 'scheduled';
  }

  function findConflicts(sessions) {
    const byDate = new Map();
    for (const s of sessions || []) {
      if (s.status === 'absent') continue;
      const startMin = parseTimeMinutes(s.start);
      const endMin = parseTimeMinutes(s.end);
      if (startMin === null || endMin === null || endMin <= startMin) continue;
      if (!byDate.has(s.date)) byDate.set(s.date, []);
      byDate.get(s.date).push({ id: s.id, startMin, endMin });
    }

    const conflicts = new Map();
    for (const list of byDate.values()) {
      list.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          if (list[j].startMin < list[i].endMin) {
            if (!conflicts.has(list[i].id)) conflicts.set(list[i].id, []);
            if (!conflicts.has(list[j].id)) conflicts.set(list[j].id, []);
            conflicts.get(list[i].id).push(list[j].id);
            conflicts.get(list[j].id).push(list[i].id);
          } else {
            break;
          }
        }
      }
    }
    return conflicts;
  }

  function resolveSessionFee(session, studentMap, state) {
    if (session.type !== 'tutor') return 0;
    if (session.fee !== null && session.fee !== undefined && session.fee !== '') {
      return Math.round(Number(session.fee) || 0);
    }
    const st = studentMap.get(session.studentId);
    if (!st) return 0;
    const monthKey = typeof session.date === 'string' && session.date.length >= 7 ? session.date.slice(0, 7) : '';
    if (state && monthKey) {
      return resolveStudentMonthRate(state, st, monthKey).rate;
    }
    return Math.round(Number(st.defaultRate) || 0);
  }

  function isBillable(session) {
    return session.type === 'tutor' && Boolean(SESSION_STATUS[session.status]?.billable);
  }

  function computeMonthSummary(state, monthKey) {
    const students = state?.students || [];
    const sessions = state?.sessions || [];
    const payments = state?.payments || {};
    const adjustments = state?.adjustments || {};
    const studentMap = new Map(students.map((s) => [s.id, s]));

    const monthSessions = sessions
      .filter((s) => typeof s.date === 'string' && s.date.startsWith(monthKey + '-'))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));

    const perStudent = new Map();
    for (const st of students) {
      const rateInfo = resolveStudentMonthRate(state, st, monthKey);
      perStudent.set(st.id, {
        student: st,
        monthRate: rateInfo.rate,
        rateConfirmed: rateInfo.confirmed,
        checkedCount: 0,
        extraSessions: 0,
        extraNote: '',
        taughtCount: 0,
        scheduledCount: 0,
        absentCount: 0,
        customFeeCount: 0,
        totalDue: 0,
        paidAmount: 0,
        remaining: 0,
        overpaid: 0,
        billableSessions: [],
        slots: getStudentMonthSlots(state, st, monthKey),
      });
    }

    for (const s of monthSessions) {
      if (s.type !== 'tutor') continue;
      if (!perStudent.has(s.studentId)) {
        const fallbackSt = { id: s.studentId, name: s.title || '(Đã xóa)', defaultRate: s.fee || 0, fixedDays: [], active: false };
        const rateInfo = resolveStudentMonthRate(state, fallbackSt, monthKey);
        perStudent.set(s.studentId, {
          student: fallbackSt,
          monthRate: rateInfo.rate,
          rateConfirmed: rateInfo.confirmed,
          checkedCount: 0,
          extraSessions: 0,
          extraNote: '',
          taughtCount: 0,
          scheduledCount: 0,
          absentCount: 0,
          customFeeCount: 0,
          totalDue: 0,
          paidAmount: 0,
          remaining: 0,
          overpaid: 0,
          billableSessions: [],
          slots: getStudentMonthSlots(state, fallbackSt, monthKey),
        });
      }
    }

    let taughtCount = 0;
    let scheduledCount = 0;
    let absentCount = 0;
    let totalEarned = 0;
    let totalPaid = 0;
    let totalRemaining = 0;
    let unconfirmedRateCount = 0;
    const rows = [];

    for (const row of perStudent.values()) {
      for (const s of row.slots) {
        const hasCustomFee = s.fee !== null && s.fee !== undefined && s.fee !== '';
        const fee = hasCustomFee ? Math.round(Number(s.fee) || 0) : row.monthRate;
        s.resolvedFee = fee;
        s.hasCustomFee = hasCustomFee && fee !== row.monthRate;
        if (s.hasCustomFee) row.customFeeCount += 1;

        if (isBillable(s)) {
          row.checkedCount += 1;
          row.totalDue += fee;
          row.billableSessions.push({ ...s, resolvedFee: fee });
        } else if (s.status === 'absent') {
          row.absentCount += 1;
        } else {
          row.scheduledCount += 1;
        }
      }

      const adj = adjustments[monthStudentKey(monthKey, row.student.id)];
      const rawExtra = Math.round(Number(adj?.extraSessions) || 0);
      const extraSessions = Math.max(-row.checkedCount, rawExtra);
      const extraFee = extraSessions * row.monthRate;

      row.extraSessions = extraSessions;
      row.extraNote = adj?.note || '';
      row.taughtCount = row.checkedCount + extraSessions;
      row.totalDue = Math.max(0, row.totalDue + extraFee);

      const pEntry = payments[monthStudentKey(monthKey, row.student.id)];
      const paid = Math.max(0, Math.round(Number(pEntry?.paidAmount) || 0));
      row.paidAmount = paid;
      row.paymentNote = pEntry?.note || '';
      row.remaining = Math.max(0, row.totalDue - paid);
      row.overpaid = Math.max(0, paid - row.totalDue);

      taughtCount += row.taughtCount;
      scheduledCount += row.scheduledCount;
      absentCount += row.absentCount;
      totalEarned += row.totalDue;
      totalPaid += paid;
      totalRemaining += row.remaining;

      if (row.student.active || row.taughtCount > 0 || row.scheduledCount > 0 || row.absentCount > 0 || paid > 0) {
        if (row.student.active && !row.rateConfirmed) unconfirmedRateCount += 1;
        rows.push(row);
      }
    }

    rows.sort((a, b) => b.remaining - a.remaining || a.student.name.localeCompare(b.student.name, 'vi'));

    return {
      monthKey,
      taughtCount,
      scheduledCount,
      absentCount,
      totalEarned,
      totalPaid,
      totalRemaining,
      unconfirmedRateCount,
      rows,
      monthSessions,
    };
  }

  function buildZaloMessage(studentRow, monthKey) {
    const [year, month] = monthKey.split('-');
    const st = studentRow.student;
    const sessions = studentRow.billableSessions || [];
    const header = `Chào phụ huynh bé ${st.name}, em gửi tổng kết học phí tháng ${Number(month)}/${year} ạ:`;

    if (studentRow.taughtCount === 0) {
      return `${header}\n- Số buổi đã học: 0 buổi\n- Tổng học phí: 0đ`;
    }

    const lines = [header];
    if (studentRow.extraSessions > 0) {
      const extraNote = studentRow.extraNote ? ` (${studentRow.extraNote})` : '';
      lines.push(`- Buổi đã học trước đó: ${studentRow.extraSessions} buổi${extraNote}`);
    } else if (studentRow.extraSessions < 0) {
      lines.push(`- Điều chỉnh số buổi: ${studentRow.extraSessions} buổi`);
    }

    if (sessions.length > 0) {
      const allSameAsMonthRate = sessions.every((s) => s.resolvedFee === studentRow.monthRate);
      if (allSameAsMonthRate) {
        const dates = sessions
          .map((s) => formatDateVN(s.date) + (s.status === 'makeup' ? ' (bù)' : ''))
          .join(', ');
        lines.push(`- Các buổi trên lịch (${sessions.length} buổi): ${dates}`);
        lines.push(`- Đơn giá tháng ${Number(month)}: ${formatVND(studentRow.monthRate)}/buổi`);
      } else {
        lines.push(`- Chi tiết ${sessions.length} buổi trên lịch:`);
        for (const s of sessions) {
          const tag = s.status === 'makeup' ? ' (dạy bù)' : '';
          lines.push(`  • ${formatDateVN(s.date)}${tag}: ${formatVND(s.resolvedFee)}`);
        }
      }
    } else {
      lines.push(`- Đơn giá tháng ${Number(month)}: ${formatVND(studentRow.monthRate)}/buổi`);
    }

    lines.push(`- Tổng cộng: ${studentRow.taughtCount} buổi = ${formatVND(studentRow.totalDue)}`);
    if (studentRow.paidAmount > 0) {
      lines.push(`- Đã thanh toán: ${formatVND(studentRow.paidAmount)}`);
      if (studentRow.remaining > 0) {
        lines.push(`- Còn lại: ${formatVND(studentRow.remaining)}`);
      } else if (studentRow.overpaid > 0) {
        lines.push(`- Đóng dư chuyển sang tháng sau: ${formatVND(studentRow.overpaid)}`);
      } else {
        lines.push('- Trạng thái: Đã hoàn tất học phí tháng này. Em cảm ơn ạ!');
      }
    }
    return lines.join('\n');
  }

  return {
    SESSION_STATUS,
    DAY_SHORT,
    formatDateYMD,
    parseDateYMD,
    todayYMD,
    addDaysYMD,
    getIsoWeekday,
    getWeekStartMonday,
    parseTimeMinutes,
    formatVND,
    formatDateVN,
    genId,
    fixedSessionId,
    courseSessionId,
    monthStudentKey,
    normalizeFixedDays,
    resolveStudentMonthRate,
    validateStudent,
    validateCourse,
    validateSession,
    generateRecurringSessions,
    getMonthFixedDates,
    expandSessionsForDates,
    removeLegacyStudyByTitle,
    getStudentMonthSlots,
    nextAttendanceStatus,
    findConflicts,
    resolveSessionFee,
    isBillable,
    computeMonthSummary,
    buildZaloMessage,
  };
});
