(function () {
  'use strict';

  const L = window.TutorLogic;
  const DAY_NAMES = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

  // Board ID from ?so=<slug> (default: 'main') so friends can also create their own separate board
  const params = new URLSearchParams(window.location.search);
  const rawBoard = (params.get('so') || 'main').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const boardId = rawBoard.slice(0, 40) || 'main';

  const DATA_KEY = `giasu_data_v2_${boardId}`;
  const PIN_KEY = `giasu_pin_v2_${boardId}`;
  const PENDING_KEY = `giasu_pending_v2_${boardId}`;
  const API_BASE = String(window.GIASUGIOI_API_BASE || '').replace(/\/+$/, '');
  const isCloudHost = Boolean(API_BASE) || window.location.protocol === 'https:' || (window.location.protocol === 'http:' && window.location.hostname !== '');

  let useCloud = isCloudHost;
  let boardPin = localStorage.getItem(PIN_KEY) || '';
  let currentRole = 'editor'; // 'editor' | 'viewer'
  let state = loadLocalData();
  let activeMonth = L.todayYMD().slice(0, 7);
  let weekMonday = L.getWeekStartMonday(L.todayYMD());
  let studentSearch = '';
  let filterDebtOnly = false;

  let saveTimer = null;
  let saveInFlight = false;
  let saveQueued = false;

  function hasPendingSync() { return localStorage.getItem(PENDING_KEY) === '1'; }
  function setPendingSync(flag) {
    if (flag) localStorage.setItem(PENDING_KEY, '1');
    else localStorage.removeItem(PENDING_KEY);
  }

  let editingSessionId = null;
  let editingVirtualSlot = null;
  let selectedStatus = 'scheduled';
  let editingStudentId = null;
  let payingStudentId = null;
  let payingRowDue = 0;
  let adjustingRow = null;
  let feeEditingRow = null;
  let rateEditingRow = null;
  let editingCourseId = null;
  let convertingLegacyTitle = '';
  let toastTimer = null;
  let undoCountdownTimer = null;
  let undoRestoreFn = null;

  const $ = (id) => document.getElementById(id);

  function emptyState() {
    return { students: [], courses: [], sessions: [], payments: {}, adjustments: {}, monthlyRates: {}, version: 0 };
  }

  function normalizeState(raw) {
    return {
      students: Array.isArray(raw?.students) ? raw.students : [],
      courses: Array.isArray(raw?.courses) ? raw.courses : [],
      sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
      payments: raw?.payments && typeof raw.payments === 'object' ? raw.payments : {},
      adjustments: raw?.adjustments && typeof raw.adjustments === 'object' ? raw.adjustments : {},
      monthlyRates: raw?.monthlyRates && typeof raw.monthlyRates === 'object' ? raw.monthlyRates : {},
      version: Number(raw?.version) || 0,
    };
  }

  function loadLocalData() {
    try {
      const raw = localStorage.getItem(DATA_KEY);
      return raw ? normalizeState(JSON.parse(raw)) : emptyState();
    } catch {
      return emptyState();
    }
  }

  function saveLocalData() {
    localStorage.setItem(DATA_KEY, JSON.stringify(state));
  }

  function isReadOnly() {
    return useCloud && currentRole === 'viewer';
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function dismissUndoBanner() {
    clearInterval(undoCountdownTimer);
    undoCountdownTimer = null;
    undoRestoreFn = null;
    $('undoToast').classList.add('hidden');
  }

  function showUndoBanner(label, onRestore) {
    dismissUndoBanner();
    undoRestoreFn = onRestore;
    let remainingSec = 10;
    const renderText = () => {
      $('undoToastMsg').textContent = `${label} (${remainingSec}s)`;
    };
    renderText();
    $('undoToast').classList.remove('hidden');
    undoCountdownTimer = setInterval(() => {
      remainingSec -= 1;
      if (remainingSec <= 0) {
        dismissUndoBanner();
      } else {
        renderText();
      }
    }, 1000);
  }

  function setSyncBadge(kind, text) {
    const el = $('syncBadge');
    el.className = 'badge badge-' + kind;
    el.textContent = text;
  }

  // --- Cloudflare D1 Cloud Sync + Offline Queue ---
  async function loadFromCloud(silent) {
    if (!isCloudHost) {
      useCloud = false;
      setSyncBadge('local', 'Lưu trên máy');
      renderAll();
      return;
    }
    if (!navigator.onLine) {
      setSyncBadge('syncing', hasPendingSync() ? '📴 Ngoại tuyến (chờ đồng bộ)' : '📴 Đang dùng không cần mạng');
      renderAll();
      return;
    }
    // If offline edits exist, push them first so reconnect never discards offline ticks.
    if (hasPendingSync() && !isReadOnly()) {
      await flushCloudSave();
      if (hasPendingSync()) return;
    }
    setSyncBadge('syncing', 'Đang tải mây...');
    try {
      const res = await fetch(`${API_BASE}/api/state?board=${encodeURIComponent(boardId)}`, {
        headers: boardPin ? { 'X-Board-Pin': boardPin } : {},
      });
      if (res.status === 404 && !res.headers.get('content-type')?.includes('application/json')) {
        useCloud = false;
        setSyncBadge('local', 'Lưu trên máy');
        renderAll();
        return;
      }
      const payload = await res.json();
      useCloud = true;

      if (res.status === 401 && payload.requirePin) {
        currentRole = 'viewer';
        setSyncBadge('error', 'Cần nhập mã PIN');
        $('pinUnlockMsg').textContent = payload.error || 'Sổ này yêu cầu mã PIN để xem.';
        $('pinUnlockModal').showModal();
        renderAll();
        return;
      }

      if (!payload.ok) throw new Error(payload.error || 'Không tải được dữ liệu');

      state = normalizeState({ ...payload.data, version: payload.version });
      currentRole = payload.role === 'viewer' ? 'viewer' : 'editor';
      saveLocalData();
      setSyncBadge('synced', currentRole === 'viewer' ? 'Cloudflare (Chỉ xem)' : '☁️ Đã lưu trên mây');
      renderAll();
      if (!silent) showToast('Đã đồng bộ dữ liệu mới nhất từ Cloudflare.');
    } catch (err) {
      setSyncBadge('syncing', hasPendingSync() ? '📴 Ngoại tuyến (chờ đồng bộ)' : '📴 Đang dùng không cần mạng');
      if (!silent) showToast('Không có mạng — đang dùng bản lưu sẵn trên máy.');
      renderAll();
    }
  }

  async function saveToCloudOnce() {
    if (!useCloud || isReadOnly()) return 'skip';
    if (!navigator.onLine) {
      setPendingSync(true);
      setSyncBadge('syncing', '📴 Đã lưu máy (chờ mạng)');
      return 'offline';
    }
    setSyncBadge('syncing', 'Đang lưu...');
    try {
      const res = await fetch(`${API_BASE}/api/state?board=${encodeURIComponent(boardId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(boardPin ? { 'X-Board-Pin': boardPin } : {}),
        },
        body: JSON.stringify({
          baseVersion: state.version,
          data: {
            students: state.students,
            courses: state.courses,
            sessions: state.sessions,
            payments: state.payments,
            adjustments: state.adjustments,
            monthlyRates: state.monthlyRates,
          },
        }),
      });
      const payload = await res.json();
      if (res.status === 409 && payload.conflict) {
        setSyncBadge('error', 'Có người vừa sửa');
        const reload = confirm('Thiết bị khác vừa lưu bản mới hơn. Bấm OK để tải bản mới nhất về tránh mất dữ liệu.');
        if (reload) {
          setPendingSync(false);
          await loadFromCloud(false);
        }
        return 'conflict';
      }
      if (!payload.ok) throw new Error(payload.error || 'Lưu thất bại');
      state.version = Number(payload.version) || state.version + 1;
      setPendingSync(false);
      saveLocalData();
      setSyncBadge('synced', '☁️ Đã lưu trên mây');
      return 'ok';
    } catch (err) {
      setPendingSync(true);
      setSyncBadge('syncing', '📴 Đã lưu máy (chờ mạng)');
      return 'error';
    }
  }

  // Serializes rapid edits so fast multi-taps never collide with their own baseVersion.
  async function flushCloudSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!useCloud || isReadOnly()) return;
    if (saveInFlight) {
      saveQueued = true;
      return;
    }
    saveInFlight = true;
    try {
      do {
        saveQueued = false;
        const outcome = await saveToCloudOnce();
        if (outcome !== 'ok') break;
      } while (saveQueued);
    } finally {
      saveInFlight = false;
    }
  }

  function scheduleCloudSave() {
    if (!useCloud || isReadOnly()) return;
    if (!navigator.onLine) {
      setSyncBadge('syncing', '📴 Đã lưu máy (chờ mạng)');
      return;
    }
    setSyncBadge('syncing', 'Đang lưu...');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { flushCloudSave(); }, 300);
  }

  async function persistChange() {
    saveLocalData();
    if (useCloud && !isReadOnly()) setPendingSync(true);
    renderAll();
    if (useCloud && !isReadOnly()) {
      scheduleCloudSave();
    }
  }

  // --- Render ---
  function renderAll() {
    $('monthPicker').value = activeMonth;
    $('ledgerMonthTitle').textContent = activeMonth;
    $('readOnlyBanner').classList.toggle('hidden', !isReadOnly());
    $('syncNowBtn').classList.toggle('hidden', !useCloud);
    $('addScheduleBtn').disabled = isReadOnly();
    $('addStudentBtn').disabled = isReadOnly();
    $('manageCoursesBtn').disabled = isReadOnly();
    const activeCoursesCount = (state.courses || []).filter((c) => c.active !== false).length;
    $('manageCoursesBtn').textContent = activeCoursesCount > 0 ? `📚 Môn cố định (${activeCoursesCount})` : '📚 Môn học cố định';
    $('loadDemoBtn').classList.toggle('hidden', state.students.length > 0 || isReadOnly());

    if (boardId !== 'main') {
      $('boardBadge').textContent = `Sổ: ${boardId}`;
      $('boardBadge').classList.remove('hidden');
    } else {
      $('boardBadge').classList.add('hidden');
    }

    $('shareLinkInput').value = API_BASE ? `${API_BASE}${boardId !== 'main' ? '/?so=' + boardId : '/'}` : window.location.href;
    $('storageExplain').innerHTML = useCloud
      ? 'Dữ liệu đang được lưu tự động trên <strong>Cloudflare D1</strong>. Bạn thoát web, tắt máy hay mở trên điện thoại khác đều còn nguyên dữ liệu.'
      : 'Bạn đang mở bản chạy nội bộ (dữ liệu lưu tạm trong trình duyệt này). Khi mở bằng link HTTPS Cloudflare, dữ liệu sẽ tự lưu trên mây.';

    renderSummary();
    renderStudentCards();
    renderWeekGrid();
  }

  function renderSummary() {
    const sum = L.computeMonthSummary(state, activeMonth);
    $('statTaught').textContent = `${sum.taughtCount} buổi`;
    $('statTaughtSub').textContent = `${sum.scheduledCount} chưa học · ${sum.absentCount} đã nghỉ`;
    $('statEarned').textContent = L.formatVND(sum.totalEarned);
    $('statRemaining').textContent = sum.totalRemaining > 0
      ? `Còn nợ: ${L.formatVND(sum.totalRemaining)}`
      : 'Đã thu đủ!';
    $('statRemaining').className = 'stat-value ' + (sum.totalRemaining > 0 ? 'debt-due' : 'debt-zero');
    $('statPaidSub').textContent = `Đã thu: ${L.formatVND(sum.totalPaid)}`;
  }

  function formatFixedScheduleText(st) {
    const days = L.normalizeFixedDays(st.fixedDays);
    if (days.length === 0) return 'Chưa cài lịch cố định';
    const dayStr = days.map((d) => L.DAY_SHORT[d]).join(', ');
    return `${dayStr} · ${st.fixedStart || '18:00'}–${st.fixedEnd || '20:00'}`;
  }

  function renderStudentCards() {
    const container = $('studentCards');
    container.innerHTML = '';
    const sum = L.computeMonthSummary(state, activeMonth);

    // Monthly price review banner when entering a new month
    const rateBanner = $('monthRateBanner');
    if (sum.unconfirmedRateCount > 0) {
      rateBanner.innerHTML = '';
      const txt = document.createElement('span');
      txt.innerHTML = `<strong>⚠ Tháng ${activeMonth}:</strong> Có ${sum.unconfirmedRateCount} học sinh chưa chốt đơn giá cho tháng mới. Hãy xác nhận hoặc cập nhật giá dạy để tránh lệch tiền.`;
      rateBanner.appendChild(txt);
      if (!isReadOnly()) {
        const confirmAllBtn = document.createElement('button');
        confirmAllBtn.type = 'button';
        confirmAllBtn.className = 'btn btn-primary btn-sm';
        confirmAllBtn.textContent = '✓ Giữ nguyên giá cũ cho tất cả';
        confirmAllBtn.onclick = () => confirmAllMonthRates(sum.rows);
        rateBanner.appendChild(confirmAllBtn);
      }
      rateBanner.classList.remove('hidden');
    } else {
      rateBanner.classList.add('hidden');
    }

    const filterBar = $('studentFilterBar');
    const showFilter = sum.rows.length >= 3 || Boolean(studentSearch) || filterDebtOnly;
    filterBar.classList.toggle('hidden', !showFilter);
    $('filterDebtBtn').classList.toggle('active-filter', filterDebtOnly);

    const q = studentSearch.trim().toLowerCase();
    const visibleRows = sum.rows.filter((r) => {
      if (filterDebtOnly && r.remaining <= 0) return false;
      if (q) {
        const hay = `${r.student.name} ${r.student.subject || ''} ${r.student.parentInfo || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sum.rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'card';
      empty.style.textAlign = 'center';
      empty.style.padding = '28px';
      empty.innerHTML =
        '<p class="muted" style="margin-bottom:12px;">Chưa có học sinh nào. Hãy bấm <strong>+ Thêm học sinh</strong> (kèm lịch dạy cố định hằng tuần) để tạo bảng tích tháng tự động.</p>';
      container.appendChild(empty);
      renderArchivedStudents();
      return;
    }

    if (visibleRows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'card';
      empty.style.textAlign = 'center';
      empty.style.padding = '22px';
      empty.innerHTML = '<p class="muted" style="margin:0;">Không tìm thấy học sinh nào khớp bộ lọc hiện tại.</p>';
      container.appendChild(empty);
      renderArchivedStudents();
      return;
    }

    for (const r of visibleRows) {
      const card = document.createElement('article');
      card.className = 'student-card';

      // Top header: info + money summary
      const top = document.createElement('div');
      top.className = 'student-card-top';

      const info = document.createElement('div');
      const nameRow = document.createElement('div');
      nameRow.className = 'student-name-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'student-name';
      nameEl.textContent = r.student.name;
      nameRow.appendChild(nameEl);

      const schedPill = document.createElement('span');
      schedPill.className = 'schedule-pill';
      schedPill.textContent = formatFixedScheduleText(r.student);
      nameRow.appendChild(schedPill);
      info.appendChild(nameRow);

      const sub = document.createElement('div');
      sub.className = 'stat-sub';
      sub.style.marginTop = '5px';
      sub.style.display = 'flex';
      sub.style.flexWrap = 'wrap';
      sub.style.alignItems = 'center';
      sub.style.gap = '6px';

      const rateBtnInline = document.createElement('button');
      rateBtnInline.type = 'button';
      rateBtnInline.className = 'rate-inline-btn';
      rateBtnInline.disabled = isReadOnly();
      rateBtnInline.textContent = `Giá tháng ${activeMonth}: ${L.formatVND(r.monthRate)}/buổi` + (r.rateConfirmed ? '' : ' (chưa chốt)') + (isReadOnly() ? '' : ' ✎');
      rateBtnInline.title = 'Bấm để đổi đơn giá riêng cho tháng này';
      rateBtnInline.onclick = () => openMonthRateModal(r);
      sub.appendChild(rateBtnInline);

      const extraMeta = [r.student.subject, r.student.parentInfo].filter(Boolean).join(' · ');
      if (extraMeta) {
        const metaSpan = document.createElement('span');
        metaSpan.textContent = extraMeta;
        sub.appendChild(metaSpan);
      }
      info.appendChild(sub);

      const moneyBox = document.createElement('div');
      moneyBox.className = 'student-money-box';

      const mSessions = document.createElement('div');
      mSessions.className = 'money-metric';
      mSessions.innerHTML = `<div class="m-label">Tổng buổi dạy</div><div class="m-val">${r.taughtCount} buổi</div>`;

      const mTotal = document.createElement('div');
      mTotal.className = 'money-metric';
      mTotal.innerHTML = `<div class="m-label">Thành tiền</div><div class="m-val stat-money">${L.formatVND(r.totalDue)}</div>`;

      const mDebt = document.createElement('div');
      mDebt.className = 'money-metric';
      if (r.remaining > 0) {
        mDebt.innerHTML = `<div class="m-label">Đã thu ${L.formatVND(r.paidAmount)}</div><div class="m-val debt-due">Còn nợ: ${L.formatVND(r.remaining)}</div>`;
      } else if (r.overpaid > 0) {
        mDebt.innerHTML = `<div class="m-label">Đã thu ${L.formatVND(r.paidAmount)}</div><div class="m-val debt-zero">Dư: ${L.formatVND(r.overpaid)}</div>`;
      } else {
        mDebt.innerHTML = `<div class="m-label">Công nợ</div><div class="m-val debt-zero">${r.totalDue > 0 ? '✓ Đã thu đủ' : '0đ'}</div>`;
      }

      moneyBox.append(mSessions, mTotal, mDebt);
      top.append(info, moneyBox);
      card.appendChild(top);

      // Prompt strip if this month's rate has not been confirmed yet
      if (r.student.active && !r.rateConfirmed && !isReadOnly()) {
        const strip = document.createElement('div');
        strip.className = 'rate-strip';
        const stripText = document.createElement('span');
        stripText.textContent = `Sang tháng ${activeMonth}: chưa chốt đơn giá (tạm tính ${L.formatVND(r.monthRate)}/buổi).`;
        const stripBtns = document.createElement('div');
        stripBtns.className = 'btn-group';

        const keepBtn = document.createElement('button');
        keepBtn.type = 'button';
        keepBtn.className = 'btn btn-ghost btn-sm';
        keepBtn.textContent = `✓ Giữ ${L.formatVND(r.monthRate)}`;
        keepBtn.onclick = () => confirmSingleMonthRate(r.student, r.monthRate, false);

        const changeBtn = document.createElement('button');
        changeBtn.type = 'button';
        changeBtn.className = 'btn btn-primary btn-sm';
        changeBtn.textContent = '✎ Đổi giá';
        changeBtn.onclick = () => openMonthRateModal(r);

        stripBtns.append(keepBtn, changeBtn);
        strip.append(stripText, stripBtns);
        card.appendChild(strip);
      }

      // Middle: Monthly Attendance Check Grid (Fixed Schedule + Extra)
      const att = document.createElement('div');
      att.className = 'attendance-section';

      const attHead = document.createElement('div');
      attHead.className = 'attendance-head';
      const attTitle = document.createElement('span');
      attTitle.innerHTML = `<strong>Điểm danh ${activeMonth}:</strong> ` +
        `<span class="muted">Dạy ${r.checkedCount} · Nghỉ ${r.absentCount} · Chưa học ${r.scheduledCount}</span>` +
        (r.customFeeCount > 0 ? ` · <span style="color:#b45309;font-weight:600;">⚠ ${r.customFeeCount} buổi giá riêng</span>` : '');
      attHead.appendChild(attTitle);

      if (!isReadOnly()) {
        const attBtns = document.createElement('div');
        attBtns.className = 'btn-group wrap';

        const feesBtn = document.createElement('button');
        feesBtn.type = 'button';
        feesBtn.className = 'btn btn-ghost btn-sm';
        feesBtn.textContent = '💲 Giá buổi';
        feesBtn.onclick = () => openSessionFeesModal(r);

        const extraBtn = document.createElement('button');
        extraBtn.type = 'button';
        extraBtn.className = 'btn btn-ghost btn-sm';
        extraBtn.textContent = '+ Buổi bù';
        extraBtn.onclick = () => openNewExtraSessionForStudent(r.student);

        attBtns.append(feesBtn, extraBtn);
        attHead.appendChild(attBtns);
      }
      att.appendChild(attHead);

      const chipGrid = document.createElement('div');
      chipGrid.className = 'chip-grid';

      if (r.slots.length === 0) {
        const hint = document.createElement('span');
        hint.className = 'muted';
        hint.textContent = 'Chưa có lịch dạy cố định — bấm "Sửa HS" để chọn các thứ dạy trong tuần.';
        chipGrid.appendChild(hint);
      } else {
        for (const slot of r.slots) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.disabled = isReadOnly();
          chip.className = `day-chip chip-${slot.status}`;

          const icon = slot.status === 'taught' || slot.status === 'makeup'
            ? '✓'
            : (slot.status === 'absent' ? '✕' : '○');
          const tag = slot.status === 'makeup'
            ? ' (bù)'
            : (!slot.isFixed ? ' (ngoài lịch)' : '');

          let chipHtml = `<span>${icon} ${slot.weekdayLabel} ${L.formatDateVN(slot.date)}</span>`;
          if (tag) chipHtml += `<span class="chip-tag">${tag}</span>`;
          if (slot.hasCustomFee) {
            chipHtml += `<span class="chip-fee-warn">${L.formatVND(slot.resolvedFee)}</span>`;
          }
          chip.innerHTML = chipHtml;
          chip.title = `${slot.start}–${slot.end} · ${L.SESSION_STATUS[slot.status]?.label || ''} · ${L.formatVND(slot.resolvedFee)}` +
            (slot.note ? ` · ${slot.note}` : '') + ' (Bấm để đổi trạng thái)';
          chip.onclick = () => toggleAttendanceSlot(r.student, slot);
          chipGrid.appendChild(chip);
        }
      }
      att.appendChild(chipGrid);
      card.appendChild(att);

      // Footer: Prior/adjusted sessions + 4 concise primary actions
      const foot = document.createElement('div');
      foot.className = 'student-card-footer';

      const leftInfo = document.createElement('div');
      leftInfo.className = 'btn-group wrap';
      if (r.extraSessions !== 0) {
        const tag = document.createElement('span');
        tag.className = 'prior-tag';
        const sign = r.extraSessions > 0 ? '+' : '';
        tag.textContent = `Dạy trước đó / điều chỉnh: ${sign}${r.extraSessions} buổi` +
          (r.extraNote ? ` (${r.extraNote})` : '');
        leftInfo.appendChild(tag);
      }
      if (r.paymentNote) {
        const pNote = document.createElement('span');
        pNote.className = 'stat-sub';
        pNote.textContent = `Ghi chú thu: ${r.paymentNote}`;
        leftInfo.appendChild(pNote);
      }

      const actions = document.createElement('div');
      actions.className = 'btn-group wrap';

      if (!isReadOnly()) {
        const adjBtn = document.createElement('button');
        adjBtn.type = 'button';
        adjBtn.className = 'btn btn-ghost btn-sm';
        adjBtn.textContent = '✎ Số buổi';
        adjBtn.onclick = () => openAdjustModal(r);
        actions.appendChild(adjBtn);

        const payBtn = document.createElement('button');
        payBtn.type = 'button';
        payBtn.className = 'btn btn-primary btn-sm';
        payBtn.textContent = '💵 Thu tiền';
        payBtn.onclick = () => openPaymentModal(r);
        actions.appendChild(payBtn);
      }

      const zaloBtn = document.createElement('button');
      zaloBtn.type = 'button';
      zaloBtn.className = 'btn btn-ghost btn-sm';
      zaloBtn.textContent = '📋 Zalo';
      zaloBtn.onclick = () => copyZaloMessage(r);
      actions.appendChild(zaloBtn);

      if (!isReadOnly()) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-ghost btn-sm';
        editBtn.textContent = 'Sửa HS';
        editBtn.onclick = () => openStudentModal(r.student.id);
        actions.appendChild(editBtn);
      }

      foot.append(leftInfo, actions);
      card.appendChild(foot);
      container.appendChild(card);
    }

    renderArchivedStudents();
  }

  function renderArchivedStudents() {
    const wrap = $('archivedWrap');
    const archived = state.students.filter((s) => !s.active);
    if (archived.length === 0) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    wrap.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'muted';
    title.style.margin = '0';
    title.textContent = `Học sinh đã ẩn (${archived.length}):`;
    wrap.appendChild(title);

    const list = document.createElement('div');
    list.className = 'archived-list';
    for (const st of archived) {
      const item = document.createElement('div');
      item.className = 'archived-item';
      const name = document.createElement('span');
      name.textContent = st.name + (st.subject ? ` (${st.subject})` : '');
      item.appendChild(name);
      if (!isReadOnly()) {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'btn btn-ghost btn-sm';
        restoreBtn.textContent = '↺ Hiện lại';
        restoreBtn.onclick = async () => {
          st.active = true;
          await persistChange();
          showToast(`Đã khôi phục học sinh ${st.name}.`);
        };
        item.appendChild(restoreBtn);
      }
      list.appendChild(item);
    }
    wrap.appendChild(list);
  }

  async function toggleAttendanceSlot(student, slot) {
    if (isReadOnly()) return;
    const nextStatus = L.nextAttendanceStatus(slot.status);
    const idx = state.sessions.findIndex((s) => s.id === slot.id);

    if (idx >= 0) {
      state.sessions[idx] = { ...state.sessions[idx], status: nextStatus };
    } else {
      state.sessions.push({
        id: slot.id,
        type: 'tutor',
        date: slot.date,
        start: slot.start || student.fixedStart || '18:00',
        end: slot.end || student.fixedEnd || '20:00',
        title: student.name,
        studentId: student.id,
        status: nextStatus,
        fee: null,
        note: '',
      });
    }
    await persistChange();
  }

  function renderWeekGrid() {
    const grid = $('weekGrid');
    grid.innerHTML = '';
    const today = L.todayYMD();
    const studentMap = new Map(state.students.map((s) => [s.id, s]));
    const weekDates = [];
    for (let i = 0; i < 7; i++) weekDates.push(L.addDaysYMD(weekMonday, i));

    $('weekRangeLabel').textContent = `${L.formatDateVN(weekDates[0])} – ${L.formatDateVN(weekDates[6])}`;

    const weekSessions = L.expandSessionsForDates(state, weekDates);
    const conflicts = L.findConflicts(weekSessions);

    const conflictBanner = $('conflictBanner');
    if (conflicts.size > 0) {
      conflictBanner.textContent = `⚠ Cảnh báo: Tuần này có ${conflicts.size} lịch bị trùng khung giờ (viền đỏ bên dưới).`;
      conflictBanner.classList.remove('hidden');
    } else {
      conflictBanner.classList.add('hidden');
    }

    for (let i = 0; i < 7; i++) {
      const date = weekDates[i];
      const col = document.createElement('div');
      col.className = 'day-col' + (date === today ? ' today' : '');

      const head = document.createElement('div');
      head.className = 'day-header';
      const title = document.createElement('strong');
      title.textContent = `${DAY_NAMES[i]} · ${L.formatDateVN(date)}`;
      head.appendChild(title);

      if (!isReadOnly()) {
        const addBtn = document.createElement('button');
        addBtn.className = 'day-add';
        addBtn.textContent = '+';
        addBtn.title = 'Thêm lịch vào ngày này';
        addBtn.onclick = () => openSessionModal(null, date);
        head.appendChild(addBtn);
      }

      const body = document.createElement('div');
      body.className = 'day-body';

      const dayEvents = weekSessions.filter((s) => s.date === date);
      if (dayEvents.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-day';
        empty.textContent = 'Trống';
        body.appendChild(empty);
      } else {
        for (const ev of dayEvents) {
          const card = document.createElement('button');
          card.type = 'button';
          const cls = ev.status === 'absent'
            ? 'event-absent'
            : (ev.type === 'study' ? 'event-study' : `event-${ev.status}`);
          const isConflict = conflicts.has(ev.id);
          card.className = `event-card ${cls}${isConflict ? ' event-conflict' : ''}`;
          card.onclick = () => openSessionModal(ev.id, ev.date, (ev.isVirtualFixed || ev.isVirtualCourse) ? ev : null);

          const timeRow = document.createElement('div');
          timeRow.className = 'event-time';
          const timeText = document.createElement('span');
          timeText.textContent = `${ev.start}–${ev.end}`;
          timeRow.appendChild(timeText);

          if (isConflict) {
            const cTag = document.createElement('span');
            cTag.className = 'event-conflict-tag';
            cTag.textContent = '⚠ Trùng';
            timeRow.appendChild(cTag);
          } else if (ev.type === 'tutor') {
            const statusSpan = document.createElement('span');
            statusSpan.textContent = L.SESSION_STATUS[ev.status]?.label || '';
            timeRow.appendChild(statusSpan);
          }

          const evTitle = document.createElement('div');
          evTitle.className = 'event-title';
          const st = studentMap.get(ev.studentId);
          evTitle.textContent = ev.type === 'tutor' ? (st ? st.name : ev.title || '(HS)') : ev.title;

          card.append(timeRow, evTitle);

          if (ev.type === 'tutor') {
            const meta = document.createElement('div');
            meta.className = 'event-meta';
            meta.textContent = L.formatVND(L.resolveSessionFee(ev, studentMap, state)) + (ev.note ? ` · ${ev.note}` : '');
            card.appendChild(meta);
          } else if (ev.note) {
            const meta = document.createElement('div');
            meta.className = 'event-meta';
            meta.textContent = ev.note;
            card.appendChild(meta);
          }

          body.appendChild(card);
        }
      }

      col.append(head, body);
      grid.appendChild(col);
    }
  }

  async function copyZaloMessage(row) {
    const msg = L.buildZaloMessage(row, activeMonth);
    try {
      await navigator.clipboard.writeText(msg);
      showToast('Đã copy tin nhắn chốt học phí! Dán thẳng vào Zalo.');
    } catch {
      prompt('Copy đoạn tin nhắn dưới đây để gửi Zalo:', msg);
    }
  }

  // --- Student Modal ---
  function openStudentModal(studentId) {
    if (isReadOnly()) return;
    editingStudentId = studentId || null;
    const existing = studentId ? state.students.find((s) => s.id === studentId) : null;
    $('studentModalTitle').textContent = existing ? 'Sửa học sinh & lịch cố định' : 'Thêm học sinh mới';
    $('archiveStudentBtn').classList.toggle('hidden', !existing);
    $('studentName').value = existing?.name || '';
    $('studentSubject').value = existing?.subject || '';
    $('studentRate').value = existing?.defaultRate ?? 200000;
    $('studentParent').value = existing?.parentInfo || '';
    $('studentFixedStart').value = existing?.fixedStart || '18:00';
    $('studentFixedEnd').value = existing?.fixedEnd || '20:00';

    const daySet = new Set(L.normalizeFixedDays(existing?.fixedDays));
    document.querySelectorAll('#studentFixedDays input').forEach((cb) => {
      cb.checked = daySet.has(Number(cb.value));
    });

    $('studentModal').showModal();
  }

  $('studentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly()) return;
    const fixedDays = Array.from(document.querySelectorAll('#studentFixedDays input:checked')).map((c) => Number(c.value));
    const res = L.validateStudent({
      id: editingStudentId || undefined,
      name: $('studentName').value,
      subject: $('studentSubject').value,
      defaultRate: $('studentRate').value,
      parentInfo: $('studentParent').value,
      fixedDays,
      fixedStart: $('studentFixedStart').value,
      fixedEnd: $('studentFixedEnd').value,
      active: true,
    });
    if (!res.ok) {
      alert(res.error);
      return;
    }
    if (editingStudentId) {
      const idx = state.students.findIndex((s) => s.id === editingStudentId);
      if (idx >= 0) state.students[idx] = res.value;
    } else {
      state.students.push(res.value);
      // Lock the creation month's rate so future month changes won't alter this month
      state.monthlyRates[L.monthStudentKey(activeMonth, res.value.id)] = {
        rate: res.value.defaultRate,
        confirmed: true,
      };
    }
    $('studentModal').close();
    await persistChange();
  });

  $('archiveStudentBtn').addEventListener('click', async () => {
    if (!editingStudentId || isReadOnly()) return;
    if (!confirm('Ẩn học sinh này? Lịch sử các tháng cũ vẫn được giữ nguyên.')) return;
    const st = state.students.find((s) => s.id === editingStudentId);
    if (st) st.active = false;
    $('studentModal').close();
    await persistChange();
  });

  // --- Per-Month Rate Confirmation & Per-Session Fee Editor ---
  async function confirmSingleMonthRate(student, rate, updateDefault) {
    if (isReadOnly()) return;
    const cleanRate = Math.max(0, Math.round(Number(rate) || 0));
    state.monthlyRates[L.monthStudentKey(activeMonth, student.id)] = {
      rate: cleanRate,
      confirmed: true,
    };
    if (updateDefault) {
      const st = state.students.find((s) => s.id === student.id);
      if (st) st.defaultRate = cleanRate;
    }
    await persistChange();
    showToast(`Đã chốt giá tháng ${activeMonth} cho ${student.name}: ${L.formatVND(cleanRate)}/buổi.`);
  }

  async function confirmAllMonthRates(rows) {
    if (isReadOnly()) return;
    for (const r of rows) {
      if (r.student.active && !r.rateConfirmed) {
        state.monthlyRates[L.monthStudentKey(activeMonth, r.student.id)] = {
          rate: r.monthRate,
          confirmed: true,
        };
      }
    }
    await persistChange();
    showToast(`Đã chốt đơn giá tháng ${activeMonth} cho tất cả học sinh.`);
  }

  function openMonthRateModal(row) {
    if (isReadOnly()) return;
    rateEditingRow = row;
    $('monthRateModalTitle').textContent = `Đơn giá tháng ${activeMonth} — ${row.student.name}`;
    $('monthRateHint').textContent = `Đơn giá này chỉ áp dụng cho tháng ${activeMonth} (không làm thay đổi học phí các tháng trước đã chốt).`;
    $('monthRateInput').value = row.monthRate;
    $('monthRateUpdateDefault').checked = true;
    $('monthRateModal').showModal();
  }

  $('monthRateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly() || !rateEditingRow) return;
    const rate = Math.max(0, Math.round(Number($('monthRateInput').value) || 0));
    const updateDefault = $('monthRateUpdateDefault').checked;
    $('monthRateModal').close();
    await confirmSingleMonthRate(rateEditingRow.student, rate, updateDefault);
  });

  function openSessionFeesModal(row) {
    if (isReadOnly()) return;
    feeEditingRow = row;
    $('sessionFeesModalTitle').textContent = `Giá từng buổi — ${row.student.name} (${activeMonth})`;
    $('sessionFeesHint').textContent =
      `Đơn giá mặc định tháng ${activeMonth}: ${L.formatVND(row.monthRate)}/buổi. Để trống ô giá = tự dùng giá tháng này; chỉ nhập số nếu muốn đặt giá riêng cho buổi đó.`;

    const list = $('sessionFeesList');
    list.innerHTML = '';

    if (row.slots.length === 0) {
      list.innerHTML = '<p class="muted">Tháng này chưa có buổi nào trên lịch.</p>';
    } else {
      for (const slot of row.slots) {
        const item = document.createElement('div');
        item.className = 'fee-row' + (slot.hasCustomFee ? ' fee-row-custom' : '');

        const dateCol = document.createElement('div');
        const extraTag = slot.status === 'makeup' ? ' (bù)' : (!slot.isFixed ? ' (ngoài lịch)' : '');
        dateCol.innerHTML = `<strong>${slot.weekdayLabel} ${L.formatDateVN(slot.date)}</strong>${extraTag}` +
          `<div class="stat-sub">${slot.start}–${slot.end}</div>`;

        const statusCol = document.createElement('div');
        statusCol.textContent = L.SESSION_STATUS[slot.status]?.label || slot.status;

        const inputCol = document.createElement('div');
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = '0';
        inp.step = '10000';
        inp.dataset.slotId = slot.id;
        inp.placeholder = `Mặc định (${row.monthRate})`;
        inp.value = (slot.fee !== null && slot.fee !== undefined && slot.fee !== '') ? slot.fee : '';
        inputCol.appendChild(inp);

        item.append(dateCol, statusCol, inputCol);
        list.appendChild(item);
      }
    }
    $('sessionFeesModal').showModal();
  }

  $('resetAllSessionFeesBtn').addEventListener('click', () => {
    $('sessionFeesList').querySelectorAll('input[type="number"]').forEach((inp) => {
      inp.value = '';
    });
  });

  $('sessionFeesForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly() || !feeEditingRow) return;
    const inputs = $('sessionFeesList').querySelectorAll('input[type="number"]');
    const slotMap = new Map(feeEditingRow.slots.map((s) => [s.id, s]));

    for (const inp of inputs) {
      const slot = slotMap.get(inp.dataset.slotId);
      if (!slot) continue;
      const raw = inp.value.trim();
      const newFee = raw === '' ? null : Math.max(0, Math.round(Number(raw) || 0));
      const idx = state.sessions.findIndex((s) => s.id === slot.id);

      if (idx >= 0) {
        state.sessions[idx] = { ...state.sessions[idx], fee: newFee };
      } else if (newFee !== null) {
        state.sessions.push({
          id: slot.id,
          type: 'tutor',
          date: slot.date,
          start: slot.start || feeEditingRow.student.fixedStart || '18:00',
          end: slot.end || feeEditingRow.student.fixedEnd || '20:00',
          title: feeEditingRow.student.name,
          studentId: feeEditingRow.student.id,
          status: slot.status || 'scheduled',
          fee: newFee,
          note: '',
        });
      }
    }

    $('sessionFeesModal').close();
    await persistChange();
    showToast('Đã cập nhật giá từng buổi.');
  });

  // --- Adjust Prior Sessions Modal ---
  function updateAdjustPreview() {
    if (!adjustingRow) return;
    const extra = Math.round(Number($('adjustExtraInput').value) || 0);
    const total = Math.max(0, adjustingRow.checkedCount + extra);
    const estFee = Math.max(0, adjustingRow.totalDue - adjustingRow.extraSessions * adjustingRow.monthRate + extra * adjustingRow.monthRate);
    $('adjustPreview').textContent =
      `Tính nhanh: ${adjustingRow.checkedCount} buổi tích trên lịch + (${extra >= 0 ? '+' : ''}${extra} buổi điều chỉnh) = ${total} buổi → ${L.formatVND(estFee)}`;
  }

  function openAdjustModal(row) {
    if (isReadOnly()) return;
    adjustingRow = row;
    $('adjustModalTitle').textContent = `Sửa số buổi đã dạy — ${row.student.name} (${activeMonth})`;
    $('adjustHint').textContent = `Hiện bạn đã tích ${row.checkedCount} buổi trên bảng điểm danh tháng ${activeMonth}. Nếu trước khi tạo web bạn đã dạy thêm một số buổi trong tháng này, hãy nhập ở dưới.`;
    $('adjustExtraInput').value = row.extraSessions;
    $('adjustTotalInput').value = row.taughtCount;
    $('adjustNoteInput').value = row.extraNote || '';
    updateAdjustPreview();
    $('adjustModal').showModal();
  }

  $('adjustExtraInput').addEventListener('input', () => {
    if (!adjustingRow) return;
    const extra = Math.round(Number($('adjustExtraInput').value) || 0);
    $('adjustTotalInput').value = Math.max(0, adjustingRow.checkedCount + extra);
    updateAdjustPreview();
  });

  $('adjustTotalInput').addEventListener('input', () => {
    if (!adjustingRow) return;
    const desiredTotal = Math.max(0, Math.round(Number($('adjustTotalInput').value) || 0));
    $('adjustExtraInput').value = desiredTotal - adjustingRow.checkedCount;
    updateAdjustPreview();
  });

  $('adjustForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly() || !adjustingRow) return;
    const extra = Math.round(Number($('adjustExtraInput').value) || 0);
    const key = L.monthStudentKey(activeMonth, adjustingRow.student.id);
    if (extra === 0 && !$('adjustNoteInput').value.trim()) {
      delete state.adjustments[key];
    } else {
      state.adjustments[key] = {
        extraSessions: Math.max(-adjustingRow.checkedCount, extra),
        note: $('adjustNoteInput').value.trim(),
      };
    }
    $('adjustModal').close();
    await persistChange();
    showToast('Đã cập nhật số buổi đã dạy.');
  });

  // --- Session Modal ---
  function populateStudentDropdown(selectedId) {
    const sel = $('sessionStudent');
    sel.innerHTML = '';
    const activeStudents = state.students.filter((s) => s.active || s.id === selectedId);
    if (activeStudents.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '-- Chưa có học sinh (hãy thêm trước) --';
      sel.appendChild(opt);
      return;
    }
    for (const s of activeStudents) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.name} (${L.formatVND(s.defaultRate)}/buổi)`;
      if (s.id === selectedId) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  function updateSessionModalVisibility() {
    const type = document.querySelector('input[name="sessionType"]:checked').value;
    const isTutor = type === 'tutor';
    $('studentSelectWrap').classList.toggle('hidden', !isTutor);
    $('studyTitleWrap').classList.toggle('hidden', isTutor);
    $('sessionFeeWrap').classList.toggle('hidden', !isTutor);
    $('quickStatusWrap').classList.toggle('hidden', !isTutor);
    $('recurringWrap').classList.toggle('hidden', Boolean(editingSessionId || editingVirtualSlot) || isTutor);
    checkLiveConflictPreview();
  }

  function setActiveStatusPill(status) {
    selectedStatus = status;
    document.querySelectorAll('#statusPills .pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === status);
    });
    checkLiveConflictPreview();
  }

  function checkLiveConflictPreview() {
    const preview = $('sessionConflictPreview');
    const date = $('sessionDate').value;
    const start = $('sessionStart').value;
    const end = $('sessionEnd').value;
    const type = document.querySelector('input[name="sessionType"]:checked').value;
    if (!date || !start || !end) {
      preview.classList.add('hidden');
      return;
    }
    const curId = editingSessionId || editingVirtualSlot?.id || '__preview__';
    const candidate = {
      id: curId,
      type,
      date,
      start,
      end,
      status: type === 'tutor' ? selectedStatus : 'scheduled',
    };
    const dayExpanded = L.expandSessionsForDates(state, [date]).filter((s) => s.id !== curId);
    const conflicts = L.findConflicts([...dayExpanded, candidate]);
    if (conflicts.has(curId)) {
      preview.textContent = '⚠ Khung giờ này bị trùng với một lịch khác trong ngày!';
      preview.classList.remove('hidden');
    } else {
      preview.classList.add('hidden');
    }
  }

  function openNewExtraSessionForStudent(student) {
    const today = L.todayYMD();
    const defaultDate = today.startsWith(activeMonth + '-') ? today : `${activeMonth}-01`;
    openSessionModal(null, defaultDate, null, {
      type: 'tutor',
      studentId: student.id,
      status: 'makeup',
      start: student.fixedStart || '18:00',
      end: student.fixedEnd || '20:00',
    });
  }

  function openSessionModal(sessionId, defaultDate, virtualSlot, preset) {
    if (isReadOnly() && !sessionId && !virtualSlot) return;
    const existing = sessionId ? state.sessions.find((s) => s.id === sessionId) : null;
    editingSessionId = existing ? existing.id : null;
    editingVirtualSlot = !existing && virtualSlot ? virtualSlot : null;

    const src = existing || editingVirtualSlot || preset || null;
    const isFixedTutor = Boolean(editingVirtualSlot?.isVirtualFixed) || (Boolean(existing) && existing.id.startsWith('fix_'));
    const isFixedCourse = Boolean(editingVirtualSlot?.isVirtualCourse) || Boolean(existing?.courseId) || (Boolean(existing) && existing.id.startsWith('mon_'));
    const isFixedSlot = isFixedTutor || isFixedCourse;

    $('sessionModalTitle').textContent = (existing || editingVirtualSlot) ? 'Chi tiết buổi học / dạy' : 'Thêm lịch mới';
    // Fixed-schedule sessions use status pills / cancel-today instead of Delete (deleting would regenerate the virtual slot).
    $('deleteSessionBtn').classList.toggle('hidden', !existing || isFixedSlot || isReadOnly());
    $('sessionDate').disabled = isFixedSlot;
    $('fixedDateHint').classList.toggle('hidden', !isFixedSlot);
    $('fixedDateHint').textContent = isFixedCourse
      ? 'Buổi thuộc môn học cố định — bấm "Sửa lịch cố định cả môn" để đổi giờ/thứ cho tất cả các tuần.'
      : 'Buổi cố định không đổi ngày trực tiếp (nếu dời buổi hãy chọn Đã nghỉ và thêm + Buổi bù).';

    const type = src?.type || 'tutor';
    document.querySelector(`input[name="sessionType"][value="${type}"]`).checked = true;
    const lockType = Boolean(existing || editingVirtualSlot);
    document.querySelectorAll('input[name="sessionType"]').forEach((r) => { r.disabled = lockType; });
    populateStudentDropdown(src?.studentId);

    // Shortcut for editing or converting a study subject's fixed schedule
    const showStudyShortcut = !isReadOnly() && type === 'study' && Boolean(existing || editingVirtualSlot);
    $('studyCourseShortcut').classList.toggle('hidden', !showStudyShortcut);
    if (showStudyShortcut) {
      if (isFixedCourse) {
        $('studyCourseShortcutText').textContent = 'Đang chỉnh riêng buổi này. Muốn đổi giờ/thứ cho mọi tuần?';
        $('editWholeCourseBtn').textContent = '⚙ Sửa lịch cố định cả môn';
        $('editWholeCourseBtn').onclick = () => {
          $('sessionModal').close();
          openCourseEditModal(src.courseId);
        };
      } else {
        $('studyCourseShortcutText').textContent = 'Môn này đang lưu rời từng buổi. Gom thành lịch cố định cho mọi tuần?';
        $('editWholeCourseBtn').textContent = '⚙ Đặt lịch cố định cả môn';
        $('editWholeCourseBtn').onclick = () => {
          $('sessionModal').close();
          openCourseEditFromLegacy(src.title, src);
        };
      }
    }
    $('studyCancelTodayWrap').classList.toggle('hidden', !(type === 'study' && isFixedCourse));
    $('studyCancelToday').checked = type === 'study' && src?.status === 'absent';

    $('sessionTitle').value = src?.title || '';
    const dateVal = src?.date || defaultDate || L.todayYMD();
    $('sessionDate').value = dateVal;
    $('sessionStart').value = src?.start || '18:00';
    $('sessionEnd').value = src?.end || '20:00';
    $('sessionFee').value = src && src.fee !== null && src.fee !== undefined ? src.fee : '';
    $('sessionNote').value = src?.note || '';

    $('sessionRecurring').checked = false;
    $('recurringOptions').classList.add('hidden');
    const p = L.parseDateYMD(dateVal);
    if (p) {
      const lastDay = new Date(p.year, p.month, 0).getDate();
      $('sessionRepeatUntil').value = L.formatDateYMD(p.year, p.month, lastDay);
      const wd = L.getIsoWeekday(dateVal);
      document.querySelectorAll('#recurringOptions .weekday-checks input').forEach((cb) => {
        cb.checked = Number(cb.value) === wd;
      });
    }

    setActiveStatusPill(src?.status || 'scheduled');
    updateSessionModalVisibility();

    $('sessionForm').querySelector('button[type="submit"]').disabled = isReadOnly();
    $('sessionModal').showModal();
  }

  $('sessionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly()) return;

    const type = document.querySelector('input[name="sessionType"]:checked').value;
    const studentId = $('sessionStudent').value;
    const student = state.students.find((s) => s.id === studentId);
    const existingCourseId = editingVirtualSlot?.courseId || state.sessions.find((s) => s.id === editingSessionId)?.courseId || '';
    const studyStatus = (type === 'study' && existingCourseId && $('studyCancelToday').checked) ? 'absent' : 'scheduled';
    const payload = {
      id: editingSessionId || editingVirtualSlot?.id || undefined,
      type,
      date: $('sessionDate').value,
      start: $('sessionStart').value,
      end: $('sessionEnd').value,
      studentId: type === 'tutor' ? studentId : '',
      courseId: type === 'study' ? existingCourseId : '',
      title: type === 'tutor' ? (student ? student.name : '') : $('sessionTitle').value,
      status: type === 'tutor' ? selectedStatus : studyStatus,
      fee: $('sessionFee').value,
      note: $('sessionNote').value,
    };

    if (!editingSessionId && !editingVirtualSlot && type === 'study' && $('sessionRecurring').checked) {
      const weekdays = Array.from(document.querySelectorAll('#recurringOptions .weekday-checks input:checked')).map((c) => Number(c.value));
      const until = $('sessionRepeatUntil').value;
      const gen = L.generateRecurringSessions(payload, weekdays, payload.date, until);
      if (!gen.ok) {
        alert(gen.error);
        return;
      }
      state.sessions.push(...gen.sessions);
      $('sessionModal').close();
      showToast(`Đã tạo ${gen.sessions.length} buổi học lặp theo tuần.`);
      await persistChange();
      return;
    }

    const res = L.validateSession(payload);
    if (!res.ok) {
      alert(res.error);
      return;
    }

    const idx = state.sessions.findIndex((s) => s.id === res.value.id);
    if (idx >= 0) {
      state.sessions[idx] = res.value;
    } else {
      state.sessions.push(res.value);
    }

    $('sessionModal').close();
    await persistChange();
  });

  $('deleteSessionBtn').addEventListener('click', async () => {
    if (!editingSessionId || isReadOnly()) return;
    if (!confirm('Xóa buổi này khỏi lịch?')) return;
    state.sessions = state.sessions.filter((s) => s.id !== editingSessionId);
    $('sessionModal').close();
    await persistChange();
  });

  // --- Fixed University Courses Modal ---
  function groupLegacyStudySessions() {
    const groups = new Map();
    for (const s of state.sessions || []) {
      if (s.type !== 'study' || s.courseId) continue;
      const key = String(s.title || '').trim().toLowerCase();
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { title: s.title.trim(), sessions: [] });
      groups.get(key).sessions.push(s);
    }
    return Array.from(groups.values()).map((g) => {
      g.sessions.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
      const timeSet = new Set(g.sessions.map((s) => `${s.start}-${s.end}`));
      const weekdays = L.normalizeFixedDays(g.sessions.map((s) => L.getIsoWeekday(s.date)));
      return {
        title: g.title,
        count: g.sessions.length,
        weekdays,
        startDate: g.sessions[0].date,
        endDate: g.sessions[g.sessions.length - 1].date,
        firstSession: g.sessions[0],
        hasMismatchedTimes: timeSet.size > 1,
        timeSummary: Array.from(timeSet).join(', '),
      };
    });
  }

  function renderCoursesModal() {
    const list = $('coursesList');
    list.innerHTML = '';
    const courses = (state.courses || []).filter((c) => c.active !== false);

    if (courses.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.style.margin = '4px 0';
      p.textContent = 'Chưa có môn học cố định nào. Hãy bấm "+ Thêm môn học cố định" hoặc chuyển từ danh sách bên dưới.';
      list.appendChild(p);
    } else {
      for (const c of courses) {
        const item = document.createElement('div');
        item.className = 'course-item';

        const info = document.createElement('div');
        const daysStr = L.normalizeFixedDays(c.weekdays).map((d) => L.DAY_SHORT[d]).join(', ');
        const rangeStr = (c.startDate || c.endDate)
          ? ` · ${c.startDate ? L.formatDateVN(c.startDate) : '...'}–${c.endDate ? L.formatDateVN(c.endDate) : '...'}`
          : '';
        const nameEl = document.createElement('strong');
        nameEl.textContent = c.name;
        const subEl = document.createElement('div');
        subEl.className = 'stat-sub';
        subEl.textContent = `${daysStr} · ${c.start}–${c.end}${rangeStr}${c.note ? ' · ' + c.note : ''}`;
        info.append(nameEl, subEl);

        const btns = document.createElement('div');
        btns.className = 'btn-group';
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-ghost btn-sm';
        editBtn.textContent = 'Sửa';
        editBtn.onclick = () => openCourseEditModal(c.id);
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger-ghost btn-sm';
        delBtn.textContent = 'Xóa';
        delBtn.onclick = () => deleteCourseWithUndo(c.id);
        btns.append(editBtn, delBtn);

        item.append(info, btns);
        list.appendChild(item);
      }
    }

    const legacy = groupLegacyStudySessions();
    const legSec = $('legacyCoursesSection');
    const legList = $('legacyCoursesList');
    legList.innerHTML = '';
    if (legacy.length === 0) {
      legSec.classList.add('hidden');
    } else {
      legSec.classList.remove('hidden');
      for (const g of legacy) {
        const item = document.createElement('div');
        item.className = 'course-item' + (g.hasMismatchedTimes ? ' course-item-warn' : '');

        const info = document.createElement('div');
        const daysStr = g.weekdays.map((d) => L.DAY_SHORT[d]).join(', ');
        const titleEl = document.createElement('strong');
        titleEl.textContent = g.title;
        const cntEl = document.createElement('span');
        cntEl.className = 'stat-sub';
        cntEl.textContent = ` (${g.count} buổi)`;
        const subEl = document.createElement('div');
        subEl.className = 'stat-sub';
        subEl.textContent = `${daysStr} · ${g.timeSummary}`;
        if (g.hasMismatchedTimes) {
          const warnEl = document.createElement('strong');
          warnEl.style.color = '#b45309';
          warnEl.textContent = ' · ⚠ Các buổi đang lệch giờ!';
          subEl.appendChild(warnEl);
        }
        info.append(titleEl, cntEl, subEl);

        const btns = document.createElement('div');
        btns.className = 'btn-group';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-primary btn-sm';
        btn.textContent = '⚙ Đặt lịch cố định';
        btn.onclick = () => openCourseEditFromLegacy(g.title, g.firstSession, g);
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger-ghost btn-sm';
        delBtn.textContent = 'Xóa';
        delBtn.onclick = () => deleteLegacySubjectWithUndo(g.title, g.count);
        btns.append(btn, delBtn);

        item.append(info, btns);
        legList.appendChild(item);
      }
    }
  }

  function openCoursesModal() {
    if (isReadOnly()) return;
    renderCoursesModal();
    $('coursesModal').showModal();
  }

  function openCourseEditModal(courseId) {
    if (isReadOnly()) return;
    editingCourseId = courseId || null;
    convertingLegacyTitle = '';
    const existing = courseId ? (state.courses || []).find((c) => c.id === courseId) : null;

    $('courseEditTitle').textContent = existing ? 'Sửa lịch cố định môn học' : 'Thêm môn học cố định';
    $('deleteCourseBtn').classList.toggle('hidden', !existing);
    $('courseReplaceLegacyWrap').classList.add('hidden');

    $('courseNameInput').value = existing?.name || '';
    $('courseStartInput').value = existing?.start || '07:00';
    $('courseEndInput').value = existing?.end || '09:30';
    $('courseStartDateInput').value = existing?.startDate || '';
    $('courseEndDateInput').value = existing?.endDate || '';
    $('courseNoteInput').value = existing?.note || '';

    const daySet = new Set(L.normalizeFixedDays(existing?.weekdays));
    document.querySelectorAll('#courseWeekdays input').forEach((cb) => {
      cb.checked = daySet.has(Number(cb.value));
    });

    $('courseEditModal').showModal();
  }

  function openCourseEditFromLegacy(title, refSession, groupInfo) {
    if (isReadOnly()) return;
    editingCourseId = null;
    convertingLegacyTitle = String(title || '').trim();
    const g = groupInfo || groupLegacyStudySessions().find((x) => x.title.toLowerCase() === convertingLegacyTitle.toLowerCase());

    $('courseEditTitle').textContent = `Đặt lịch cố định — ${convertingLegacyTitle}`;
    $('deleteCourseBtn').classList.add('hidden');
    $('courseReplaceLegacyWrap').classList.remove('hidden');
    $('courseReplaceLegacy').checked = true;
    $('courseReplaceLegacyLabel').textContent = `Xóa ${g ? g.count : 'các'} buổi cũ của "${convertingLegacyTitle}" để thay bằng lịch cố định thống nhất này`;

    $('courseNameInput').value = convertingLegacyTitle;
    $('courseStartInput').value = refSession?.start || g?.firstSession?.start || '07:00';
    $('courseEndInput').value = refSession?.end || g?.firstSession?.end || '09:30';
    $('courseStartDateInput').value = g?.startDate || '';
    $('courseEndDateInput').value = g?.endDate || '';
    $('courseNoteInput').value = refSession?.note || '';

    const daySet = new Set(g ? g.weekdays : [L.getIsoWeekday(refSession?.date || L.todayYMD())]);
    document.querySelectorAll('#courseWeekdays input').forEach((cb) => {
      cb.checked = daySet.has(Number(cb.value));
    });

    $('courseEditModal').showModal();
  }

  $('courseEditForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly()) return;
    const weekdays = Array.from(document.querySelectorAll('#courseWeekdays input:checked')).map((c) => Number(c.value));
    const res = L.validateCourse({
      id: editingCourseId || undefined,
      name: $('courseNameInput').value,
      weekdays,
      start: $('courseStartInput').value,
      end: $('courseEndInput').value,
      startDate: $('courseStartDateInput').value,
      endDate: $('courseEndDateInput').value,
      note: $('courseNoteInput').value,
      active: true,
    });
    if (!res.ok) {
      alert(res.error);
      return;
    }

    if (!Array.isArray(state.courses)) state.courses = [];
    if (editingCourseId) {
      const idx = state.courses.findIndex((c) => c.id === editingCourseId);
      if (idx >= 0) state.courses[idx] = res.value;
    } else {
      state.courses.push(res.value);
    }

    if (convertingLegacyTitle && $('courseReplaceLegacy').checked) {
      state.sessions = L.removeLegacyStudyByTitle(state.sessions, convertingLegacyTitle);
    }

    $('courseEditModal').close();
    if ($('coursesModal').open) renderCoursesModal();
    await persistChange();
    showToast(`Đã lưu lịch cố định cho môn "${res.value.name}".`);
  });

  async function deleteCourseWithUndo(courseId) {
    if (!courseId || isReadOnly()) return;
    const courses = state.courses || [];
    const idx = courses.findIndex((c) => c.id === courseId);
    if (idx < 0) return;
    const removedCourse = { ...courses[idx] };
    if (!confirm(`Bạn có chắc muốn xóa môn "${removedCourse.name}" khỏi tất cả các tuần không?`)) return;

    const removedOverrides = state.sessions.filter((s) => s.courseId === courseId);
    state.courses = courses.filter((c) => c.id !== courseId);
    state.sessions = state.sessions.filter((s) => s.courseId !== courseId);

    if ($('courseEditModal').open) $('courseEditModal').close();
    if ($('coursesModal').open) $('coursesModal').close();
    await persistChange();

    showUndoBanner(`Đã xóa môn "${removedCourse.name}"`, async () => {
      if (!Array.isArray(state.courses)) state.courses = [];
      if (!state.courses.some((c) => c.id === removedCourse.id)) {
        const insertAt = Math.min(idx, state.courses.length);
        state.courses.splice(insertAt, 0, removedCourse);
      }
      const existingIds = new Set(state.sessions.map((s) => s.id));
      for (const s of removedOverrides) {
        if (!existingIds.has(s.id)) state.sessions.push(s);
      }
      await persistChange();
      showToast(`Đã hoàn tác môn "${removedCourse.name}".`);
    });
  }

  async function deleteLegacySubjectWithUndo(title, count) {
    if (!title || isReadOnly()) return;
    if (!confirm(`Bạn có chắc muốn xóa tất cả ${count} buổi của môn "${title}" không?`)) return;

    const target = String(title).trim().toLowerCase();
    const removedSessions = state.sessions.filter(
      (s) => s.type === 'study' && !s.courseId && String(s.title || '').trim().toLowerCase() === target
    );
    if (removedSessions.length === 0) return;

    state.sessions = L.removeLegacyStudyByTitle(state.sessions, title);
    if ($('coursesModal').open) $('coursesModal').close();
    await persistChange();

    showUndoBanner(`Đã xóa môn "${title}"`, async () => {
      const existingIds = new Set(state.sessions.map((s) => s.id));
      for (const s of removedSessions) {
        if (!existingIds.has(s.id)) state.sessions.push(s);
      }
      await persistChange();
      showToast(`Đã hoàn tác môn "${title}".`);
    });
  }

  $('deleteCourseBtn').addEventListener('click', () => {
    if (editingCourseId) deleteCourseWithUndo(editingCourseId);
  });

  // --- Payment Modal ---
  function openPaymentModal(row) {
    if (isReadOnly()) return;
    payingStudentId = row.student.id;
    payingRowDue = row.totalDue;
    $('paymentModalTitle').textContent = `Thu học phí — ${row.student.name} (${activeMonth})`;
    $('paymentHint').textContent = `Tổng học phí cần thu tháng này: ${L.formatVND(row.totalDue)} (${row.taughtCount} buổi).`;
    $('paymentAmount').value = row.paidAmount;
    $('paymentNote').value = row.paymentNote || '';
    $('paymentModal').showModal();
  }

  $('payFullBtn').addEventListener('click', () => { $('paymentAmount').value = payingRowDue; });
  $('payZeroBtn').addEventListener('click', () => { $('paymentAmount').value = 0; });

  $('paymentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isReadOnly() || !payingStudentId) return;
    const amount = Math.max(0, Math.round(Number($('paymentAmount').value) || 0));
    const key = L.monthStudentKey(activeMonth, payingStudentId);
    state.payments[key] = {
      paidAmount: amount,
      note: $('paymentNote').value.trim(),
    };
    $('paymentModal').close();
    await persistChange();
  });

  // --- Share, Pins & Backup ---
  $('copyShareLinkBtn').addEventListener('click', async () => {
    const shareUrl = $('shareLinkInput').value || window.location.href;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Đã copy đường dẫn sổ hiện tại!');
    } catch {
      prompt('Copy đường dẫn:', shareUrl);
    }
  });

  $('createFriendBoardBtn').addEventListener('click', () => {
    const slug = $('newBoardSlug').value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!slug) {
      alert('Nhập tên ngắn không dấu cho sổ mới (VD: lop-anh-thu).');
      return;
    }
    const base = API_BASE || `${window.location.origin}${window.location.pathname.replace(/\/index\.html$/, '')}`;
    const url = `${base.replace(/\/+$/, '')}/?so=${encodeURIComponent(slug)}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    if (confirm(`Đã tạo link sổ riêng:\n${url}\n\nBấm OK để chuyển sang sổ mới này (hoặc Cancel để ở lại sổ cũ).`)) {
      window.location.href = url;
    } else {
      showToast('Đã copy link sổ riêng cho bạn bè!');
    }
  });

  $('pinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!useCloud) {
      alert('Tính năng khóa PIN chỉ áp dụng khi chạy trên link Cloudflare HTTPS.');
      return;
    }
    const newEditPin = $('editPinInput').value.trim();
    const newViewPin = $('viewPinInput').value.trim();
    try {
      const res = await fetch(`${API_BASE}/api/pins?board=${encodeURIComponent(boardId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(boardPin ? { 'X-Board-Pin': boardPin } : {}),
        },
        body: JSON.stringify({ editPin: newEditPin, viewPin: newViewPin }),
      });
      const payload = await res.json();
      if (!payload.ok) throw new Error(payload.error || 'Không lưu được mã khóa');
      boardPin = newEditPin;
      if (boardPin) localStorage.setItem(PIN_KEY, boardPin);
      else localStorage.removeItem(PIN_KEY);
      $('editPinInput').value = '';
      $('viewPinInput').value = '';
      showToast(newEditPin ? 'Đã bật khóa bảo vệ quyền chỉnh sửa!' : 'Đã tắt khóa bảo vệ.');
      await loadFromCloud(true);
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  });

  $('unlockEditBtn').addEventListener('click', () => {
    $('pinUnlockInput').value = '';
    $('pinUnlockModal').showModal();
  });

  $('pinUnlockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    boardPin = $('pinUnlockInput').value.trim();
    if (boardPin) localStorage.setItem(PIN_KEY, boardPin);
    $('pinUnlockModal').close();
    await loadFromCloud(false);
  });

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  $('exportJsonBtn').addEventListener('click', () => {
    downloadBlob(`backup-gia-su-${boardId}-${L.todayYMD()}.json`, JSON.stringify(state, null, 2), 'application/json');
    showToast('Đã tải bản sao lưu JSON.');
  });

  $('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed.students) || !Array.isArray(parsed.sessions)) {
        throw new Error('File không đúng định dạng sao lưu.');
      }
      if (!confirm('Khôi phục dữ liệu từ file này sẽ thay thế dữ liệu hiện tại. Tiếp tục?')) return;
      state = normalizeState({ ...parsed, version: state.version });
      await persistChange();
      showToast('Đã khôi phục dữ liệu thành công.');
    } catch (err) {
      alert('Không thể khôi phục: ' + err.message);
    } finally {
      e.target.value = '';
    }
  });

  $('loadDemoBtn').addEventListener('click', async () => {
    if (isReadOnly()) return;
    if (state.students.length > 0 && !confirm('Nạp dữ liệu mẫu sẽ thay thế dữ liệu hiện tại. Tiếp tục?')) return;
    const today = L.todayYMD();
    const mon = L.getWeekStartMonday(today);
    const monthKey = today.slice(0, 7);
    const fixedDatesMinh = L.getMonthFixedDates(monthKey, [2, 4]);
    const fixedDatesAn = L.getMonthFixedDates(monthKey, [3, 6]);

    const hs1 = { id: 'hs_minh', name: 'Bé Minh', subject: 'Toán lớp 9', defaultRate: 200000, parentInfo: 'Chị Lan', fixedDays: [2, 4], fixedStart: '18:00', fixedEnd: '20:00', active: true };
    const hs2 = { id: 'hs_an', name: 'Bé An', subject: 'Tiếng Anh lớp 6', defaultRate: 180000, parentInfo: 'Anh Hùng', fixedDays: [3, 6], fixedStart: '19:00', fixedEnd: '20:30', active: true };

    const sessions = [
      { id: 'u1', type: 'study', date: mon, start: '07:30', end: '10:30', title: 'Giải tích 1 (P.B402)', studentId: '', status: 'scheduled', fee: null, note: 'Mang giáo trình' },
      { id: 'u2', type: 'study', date: L.addDaysYMD(mon, 2), start: '13:00', end: '16:00', title: 'Nhập môn Lập trình', studentId: '', status: 'scheduled', fee: null, note: 'Phòng máy 3' },
    ];
    if (fixedDatesMinh[0]) sessions.push({ id: L.fixedSessionId('hs_minh', fixedDatesMinh[0]), type: 'tutor', date: fixedDatesMinh[0], start: '18:00', end: '20:00', title: 'Bé Minh', studentId: 'hs_minh', status: 'taught', fee: null, note: 'Xong chương 2' });
    if (fixedDatesMinh[1]) sessions.push({ id: L.fixedSessionId('hs_minh', fixedDatesMinh[1]), type: 'tutor', date: fixedDatesMinh[1], start: '18:00', end: '20:00', title: 'Bé Minh', studentId: 'hs_minh', status: 'absent', fee: null, note: 'Bé bị ốm' });
    if (fixedDatesAn[0]) sessions.push({ id: L.fixedSessionId('hs_an', fixedDatesAn[0]), type: 'tutor', date: fixedDatesAn[0], start: '19:00', end: '20:30', title: 'Bé An', studentId: 'hs_an', status: 'taught', fee: null, note: 'Ôn thì hiện tại đơn' });

    state = {
      version: state.version,
      students: [hs1, hs2],
      sessions,
      monthlyRates: {
        [L.monthStudentKey(monthKey, 'hs_minh')]: { rate: 200000, confirmed: true },
        [L.monthStudentKey(monthKey, 'hs_an')]: { rate: 180000, confirmed: true },
      },
      adjustments: {
        [L.monthStudentKey(monthKey, 'hs_minh')]: { extraSessions: 2, note: 'Đã dạy trước khi tạo web' },
      },
      payments: {
        [L.monthStudentKey(monthKey, 'hs_minh')]: { paidAmount: 400000, note: 'CK đợt 1' },
      },
    };
    activeMonth = monthKey;
    weekMonday = mon;
    await persistChange();
    showToast('Đã nạp dữ liệu mẫu!');
  });

  $('clearAllBtn').addEventListener('click', async () => {
    if (isReadOnly()) return;
    if (!confirm('Xóa toàn bộ học sinh, lịch và công nợ trong sổ này?')) return;
    state = { ...emptyState(), version: state.version };
    await persistChange();
    showToast('Đã xóa sạch dữ liệu.');
  });

  // --- Navigation & Wiring ---
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  function syncWeekToActiveMonth() {
    const today = L.todayYMD();
    weekMonday = activeMonth === today.slice(0, 7)
      ? L.getWeekStartMonday(today)
      : L.getWeekStartMonday(activeMonth + '-01');
  }

  function shiftMonth(delta) {
    const [y, m] = activeMonth.split('-').map(Number);
    const dt = new Date(y, m - 1 + delta, 1);
    activeMonth = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    syncWeekToActiveMonth();
    renderAll();
  }

  $('prevMonthBtn').onclick = () => shiftMonth(-1);
  $('nextMonthBtn').onclick = () => shiftMonth(1);
  $('monthPicker').onchange = (e) => {
    if (e.target.value) {
      activeMonth = e.target.value;
      syncWeekToActiveMonth();
      renderAll();
    }
  };

  $('studentSearchInput').addEventListener('input', (e) => {
    studentSearch = e.target.value;
    renderStudentCards();
  });
  $('filterDebtBtn').addEventListener('click', () => {
    filterDebtOnly = !filterDebtOnly;
    renderStudentCards();
  });

  $('prevWeekBtn').onclick = () => { weekMonday = L.addDaysYMD(weekMonday, -7); renderWeekGrid(); };
  $('nextWeekBtn').onclick = () => { weekMonday = L.addDaysYMD(weekMonday, 7); renderWeekGrid(); };
  $('todayWeekBtn').onclick = () => {
    const today = L.todayYMD();
    weekMonday = L.getWeekStartMonday(today);
    activeMonth = today.slice(0, 7);
    renderAll();
  };

  $('addScheduleBtn').onclick = () => openSessionModal(null, L.todayYMD());
  $('addStudentBtn').onclick = () => openStudentModal(null);
  $('manageCoursesBtn').onclick = () => openCoursesModal();
  $('addCourseBtn').onclick = () => openCourseEditModal(null);
  $('syncNowBtn').onclick = () => loadFromCloud(false);

  document.querySelectorAll('input[name="sessionType"]').forEach((r) => {
    r.addEventListener('change', updateSessionModalVisibility);
  });
  document.querySelectorAll('#statusPills .pill').forEach((btn) => {
    btn.addEventListener('click', () => setActiveStatusPill(btn.dataset.status));
  });
  $('sessionRecurring').addEventListener('change', (e) => {
    $('recurringOptions').classList.toggle('hidden', !e.target.checked);
  });
  ['sessionDate', 'sessionStart', 'sessionEnd'].forEach((id) => {
    $(id).addEventListener('change', checkLiveConflictPreview);
  });

  $('undoActionBtn').addEventListener('click', async () => {
    const fn = undoRestoreFn;
    dismissUndoBanner();
    if (fn) await fn();
  });
  $('undoCloseBtn').addEventListener('click', () => dismissUndoBanner());

  document.querySelectorAll('.close-modal').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog').close());
  });

  if ('serviceWorker' in navigator && isCloudHost && !API_BASE) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  window.addEventListener('online', async () => {
    if (useCloud && hasPendingSync() && !isReadOnly()) {
      await flushCloudSave();
      if (!hasPendingSync()) showToast('Đã có mạng lại — tự đồng bộ lên mây!');
    } else if (useCloud) {
      await loadFromCloud(true);
    }
  });

  window.addEventListener('offline', () => {
    if (useCloud) {
      setSyncBadge('syncing', hasPendingSync() ? '📴 Ngoại tuyến (chờ đồng bộ)' : '📴 Đang dùng không cần mạng');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && saveTimer) {
      flushCloudSave();
    }
  });

  renderAll();
  loadFromCloud(true);
})();
