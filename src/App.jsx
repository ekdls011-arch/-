import React, { useState, useEffect, useMemo, useCallback } from "react";
import * as XLSX from "xlsx";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Cell, ResponsiveContainer,
} from "recharts";
import {
  Plus, X, CalendarDays, TrendingUp, AlertTriangle, ChevronRight, Trash2, BookOpen,
  Download, Share2, Pencil,
} from "lucide-react";

/* ============================================================
   연차 원장 (Leave Ledger) — 세종장애인보호작업장
   ============================================================ */

const STORAGE_KEY = "leave-ledger-data";
const DEFAULT_SETTINGS = { scheduledDays: 245 }; // 연간 소정근로일수 기본값 (화면 하단 '설정'에서 변경)
const HOURS_PER_DAY = 6; // 1일 = 6시간 기준 환산 (이 기관 근로자 기준)
const STAFF_HOURS_PER_DAY = 8; // 소속이 '종사자'인 경우 1일 = 8시간
// 소속(dept)에 따른 1일 시간 — 소속에 '종사자'가 들어 있으면 8시간, 그 외(근로인)는 6시간
const hoursPerDay = (dept) => ((dept || "").includes("종사자") ? STAFF_HOURS_PER_DAY : HOURS_PER_DAY);

const uid = () => Math.random().toString(36).slice(2, 10);

const pad2 = (n) => String(n).padStart(2, "0");
const fmtDate = (d) => `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
const toISO = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function tenure(hireDate, asOf) {
  let years = asOf.getFullYear() - hireDate.getFullYear();
  let months = asOf.getMonth() - hireDate.getMonth();
  let days = asOf.getDate() - hireDate.getDate();
  if (days < 0) months -= 1;
  if (months < 0) { years -= 1; months += 12; }
  const totalMonths = years * 12 + months;
  return { years, months, totalMonths };
}

// 회계연도(1.1~12.31) 기준 근속년수별 연차일수표 — 기관 엑셀의 (수정된) 표와 동일
// [근속년수(이상), 연차일수]  ※ 근속년수 = 해당 연도 − 입사 연도
const TENURE_TABLE = [
  [0, 11], [1, 15], [3, 16], [5, 17], [7, 18], [9, 19], [11, 20],
  [13, 21], [15, 22], [17, 23], [19, 24], [21, 25],
];

// 회계연도 기준 연차 부여 일수
//  - 입사 연도: 월 개근 시 1일씩(최대 11일) 월차로 부여
//  - 입사 다음 해: 입사 연도에 쓰지 않고 남은 월차는 이월해서 더함
//  - 입사 다음 해 1.1 시점에 근속 1년 미만: 비례연차 = 올림(입사일~전년 12.31 일수 ÷ 365 × 15)
//    + 월차(1주년까지 월 1일씩 계속 발생, 입사 후 통틀어 최대 11일 — 지난해 발생분은 제외)
//  - 그 외: 근속년수(연도 차이)를 위 표에서 조회
// prevYearUsedHours: 지난해 사용 시간 (이월 월차 계산용)
// missed: 만근하지 못해 월차가 발생하지 않은 개월차 번호 배열 (입사 후 k번째 달, 예: [2, 5])

// 입사 후 k개월차(k=1~11)마다 만근하면 월차 1일. 미만근 달은 제외하고 totalMonths까지 발생한 일수를 셈
function monthlyEarned(totalMonths, missed) {
  const upto = Math.min(11, totalMonths);
  let n = 0;
  for (let k = 1; k <= upto; k++) if (!(missed || []).includes(k)) n++;
  return n;
}

// 날짜에 개월 수를 더함 (말일 초과 시 그 달 말일로 맞춤)
function addMonths(d, m) {
  const r = new Date(d.getFullYear(), d.getMonth() + m, 1);
  const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(d.getDate(), last));
  return r;
}

// 시작일~종료일 사이 날짜 목록 (YYYY-MM-DD). skipWeekend가 true면 토·일 제외
function expandDates(startStr, endStr, skipWeekend) {
  const out = [];
  const d = new Date(startStr + "T00:00:00");
  const end = new Date(endStr + "T00:00:00");
  if (isNaN(d) || isNaN(end)) return out;
  while (d <= end && out.length < 400) {
    const dow = d.getDay();
    if (!(skipWeekend && (dow === 0 || dow === 6))) out.push(toISO(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

function calcAccrued(hireDateStr, year, asOf, prevYearUsedHours = 0, missed = [], hpd = HOURS_PER_DAY) {
  const hire = new Date(hireDateStr + "T00:00:00");
  const hireYear = hire.getFullYear();
  if (year < hireYear || hire > asOf) return { accrued: 0, carry: 0, basis: "입사 전" };

  if (year === hireYear) {
    const { totalMonths } = tenure(hire, asOf);
    const accrued = monthlyEarned(totalMonths, missed);
    const skipped = Math.min(11, totalMonths) - accrued;
    return {
      accrued,
      carry: 0,
      basis: `입사 연도 · 월차 ${accrued}일 (${Math.min(11, totalMonths)}개월 중 만근 ${accrued}개월${skipped > 0 ? `, 미만근 ${skipped}개월 제외` : ""})`,
    };
  }

  // 입사 연도에 발생했지만 쓰지 못한 월차는 다음 해로 이월
  let carry = 0;
  if (year === hireYear + 1) {
    const earnedDays = monthlyEarned(tenure(hire, new Date(hireYear, 11, 31)).totalMonths, missed);
    carry = Math.max(0, earnedDays * hpd - prevYearUsedHours) / hpd;
  }
  const carryNote = carry > 0 ? ` + 지난해 월차 이월 ${fmtDays(carry, hpd)}` : "";

  const jan1 = new Date(year, 0, 1);
  const { years: yearsAtJan1 } = tenure(hire, jan1);
  if (yearsAtJan1 < 1) {
    const days = Math.round((jan1 - hire) / 86400000);
    const prorated = Math.ceil((days * 15) / 365 - 1e-9);
    // 월차: 지난해에 이미 발생한 개월 수는 빼고, 올해 새로 개근한 만큼만 더함 (입사 후 최대 11일)
    const monthsNow = tenure(hire, asOf).totalMonths;
    const monthly = Math.max(
      0,
      monthlyEarned(monthsNow, missed) - monthlyEarned(tenure(hire, new Date(year - 1, 11, 31)).totalMonths, missed)
    );
    return {
      accrued: prorated + monthly + carry,
      carry,
      basis: `비례연차 ${prorated}일 (입사일~전년 말 ${days}일 ÷ 365 × 15, 올림) + 월차 ${monthly}일${carryNote}`,
    };
  }

  const n = year - hireYear;
  let tableDays = 0;
  TENURE_TABLE.forEach(([minYears, d]) => {
    if (n >= minYears) tableDays = d;
  });
  return {
    accrued: tableDays + carry,
    carry,
    basis: `${year}년 회계연도 · 입사 ${n}년차 (표 기준 ${tableDays}일)${carryNote}`,
  };
}

// 선택한 회계연도(해당 연도 1.1~12.31)의 사용 기록만 골라냄
function logsInYear(list, year) {
  return (list || []).filter((l) => (l.date || "").startsWith(`${year}-`));
}

// 기록 1건의 사용 시간. 예전 버전에서 만든 '일' 단위 기록(days)도 1일=6시간으로 환산해 인식
function logHours(l, hpd = HOURS_PER_DAY) {
  if (l.hours !== undefined) return Number(l.hours) || 0;
  return (Number(l.days) || 0) * hpd;
}

// 휴가 종류
//  - 연차: 잔여 연차에서 차감, 부여를 넘긴 시간은 결근(공제 대상)
//  - 유급병가·공가: 연차 차감 없음, 공제 없음, 출근으로 처리
//  - 무급병가: 연차 차감 없음, 결근과 같은 방식으로 공제 대상이며 출근율에서도 결근으로 처리
//  ※ 예전에 등록한 기록은 종류가 없으므로 모두 '연차'로 취급
const LEAVE_TYPES = {
  annual: { label: "연차", hint: "잔여 연차에서 차감돼요." },
  paidSick: { label: "유급병가", hint: "연차를 차감하지 않고 공제도 없어요. 출근으로 처리해요." },
  unpaidSick: { label: "무급병가", hint: "연차를 차감하지 않고, 결근과 같은 방식으로 월급 공제 대상이 돼요." },
  official: { label: "공가", hint: "연차를 차감하지 않고 공제도 없어요. 출근으로 처리해요." },
};
const logType = (l) => (l && LEAVE_TYPES[l.type] ? l.type : "annual");
const sumByType = (list, type, hpd = HOURS_PER_DAY) =>
  (list || []).filter((l) => logType(l) === type).reduce((s, l) => s + logHours(l, hpd), 0);

// 연차 사용 시간 합계(시간 단위) — 병가·공가는 포함하지 않음
function usedHours(logs, hpd = HOURS_PER_DAY) {
  return logs.filter((l) => logType(l) === "annual").reduce((sum, l) => sum + logHours(l, hpd), 0);
}

// "N일 M시간" 형태로 표시 (6시간 = 1일)
function fmtDH(hours, hpd = HOURS_PER_DAY) {
  const d = Math.floor(hours / hpd);
  const h = hours % hpd;
  if (d === 0 && h === 0) return "0시간";
  if (d === 0) return `${h}시간`;
  if (h === 0) return `${d}일`;
  return `${d}일 ${h}시간`;
}

// 일수(소수 가능)를 "N일 M시간"으로 표시 — 이월 월차처럼 시간 단위가 섞인 경우용
function fmtDays(d, hpd = HOURS_PER_DAY) {
  if (Number.isInteger(d)) return `${d}일`;
  return fmtDH(Math.round(d * hpd), hpd);
}

// 연차 초과분(= 결근) 계산.
//  - 사용 기록을 날짜순으로 쌓아가며, 부여 연차(시간)를 넘어선 구간만 '결근 시간'으로 봄
//  - 공제는 누적 결근 시간을 6시간(1일) 단위로 끊어서, 월별로 새로 채워진 일수만큼만 공제
//  - 6시간이 안 되는 나머지는 다음 달로 이월되어 1일이 채워지는 달에 공제
// month: "YYYY-MM" (공제를 보려는 달)
function calcAbsence(logs, accruedDays, month, hpd = HOURS_PER_DAY) {
  const limitH = Math.round(accruedDays * hpd);
  const sorted = logs
    .filter((l) => logType(l) === "annual")
    .map((l, i) => ({ date: l.date || "", h: logHours(l, hpd), i }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i));

  let cum = 0;
  const excessByMonth = {};
  sorted.forEach((l) => {
    const before = Math.max(0, cum - limitH);
    cum += l.h;
    const after = Math.max(0, cum - limitH);
    const ex = after - before;
    if (ex > 0) {
      const ym = l.date.slice(0, 7);
      excessByMonth[ym] = (excessByMonth[ym] || 0) + ex;
    }
  });

  // 무급병가는 연차와 상관없이 해당 월의 결근 시간으로 더함
  let unpaidTotal = 0;
  logs.forEach((l) => {
    if (logType(l) !== "unpaidSick") return;
    const h = logHours(l, hpd);
    const ym = (l.date || "").slice(0, 7);
    excessByMonth[ym] = (excessByMonth[ym] || 0) + h;
    unpaidTotal += h;
  });

  let cumBefore = 0; // 선택한 달 이전까지의 누적 결근 시간
  let monthExcess = 0; // 선택한 달에 새로 생긴 결근 시간
  Object.keys(excessByMonth).forEach((ym) => {
    if (ym < month) cumBefore += excessByMonth[ym];
    else if (ym === month) monthExcess = excessByMonth[ym];
  });
  const cumThrough = cumBefore + monthExcess;
  const deductDays = Math.floor(cumThrough / hpd) - Math.floor(cumBefore / hpd);
  const carryIn = cumBefore % hpd; // 지난달에서 넘어온 시간
  const carryOut = cumThrough % hpd; // 다음 달로 넘어갈 시간
  const totalExcess = Math.max(0, cum - limitH) + unpaidTotal; // 전체 기간 누적 결근 시간 (연차 초과 + 무급병가)
  return { monthExcess, cumBefore, cumThrough, deductDays, carryIn, carryOut, totalExcess };
}

// 전년도 출근율 = (소정근로일수 − 결근일수) ÷ 소정근로일수
//  - 결근일수 = 전년도 연차 초과분(결근) 시간을 1일(6시간) 단위로 환산 (연차를 쓴 날은 출근으로 봄)
//  - 입사 연도에 근무를 시작한 경우 근무 기간만큼 소정근로일수를 비례해서 줄임
//  - 앱에 기록된 연차 사용/초과분만 쓰는 추정치 (다른 무급 결근·휴직은 반영되지 않음)
function calcAttendance(hireDateStr, prevYear, prevLogs, prevAccrued, scheduledDays, hpd = HOURS_PER_DAY) {
  const hire = new Date(hireDateStr + "T00:00:00");
  if (hire.getFullYear() > prevYear) return null;
  let sched = scheduledDays;
  if (hire.getFullYear() === prevYear) {
    const days = Math.round((new Date(prevYear, 11, 31) - hire) / 86400000) + 1;
    sched = Math.round((scheduledDays * days) / 365);
  }
  if (!(sched > 0)) return null;
  const absentHours = calcAbsence(prevLogs, prevAccrued, `${prevYear}-12`, hpd).totalExcess;
  const absentDays = absentHours / hpd;
  const rate = Math.max(0, (sched - absentDays) / sched);
  return { rate, absentDays, sched, prevYear, below: rate < 0.8 };
}

// 근속년수(완료 연수)에 해당하는 연차일수 (표 조회)
function tableDaysFor(n) {
  let d = 0;
  TENURE_TABLE.forEach(([minYears, v]) => {
    if (n >= minYears) d = v;
  });
  return d;
}

// 퇴사 정산 확인
//  - 입사일 기준: 퇴사 연도에 새로 발생한 월차 + 그해에 지난 입사 기념일(1주년, 2주년…)마다 근속년수표 일수
//  - 앱 부여(회계연도 기준): 퇴사 연도에 앱이 부여한 일수 (지난해 이월 월차는 제외)
//  - 지난 연도분은 연말에 소멸한 것으로 보고 비교하지 않음
//  - 차이 = 입사일 기준 − 앱 부여. 양수면 앱이 덜 준 연차(부족), 0 이하면 부족 없음
//  ※ 근속 1년이 지난 뒤 그해 12월 31일 전에 퇴사하면, 입사일 기준 1주년 연차(15일)와 앱이 준 비례연차의 차이만큼 부족이 생김
function calcSettlement(hireDateStr, leaveDateStr, logs, missed = [], hpd = HOURS_PER_DAY) {
  const hire = new Date(hireDateStr + "T00:00:00");
  const leave = new Date(leaveDateStr + "T00:00:00");
  if (isNaN(hire) || isNaN(leave) || leave < hire) return null;

  const hireYear = hire.getFullYear();
  const leaveYear = leave.getFullYear();

  // 입사일 기준 — 퇴사 연도(1.1~퇴사일)에 새로 발생한 연차만 (지난 연도분은 연말에 소멸한 것으로 봄)
  const { years: doneYears, totalMonths } = tenure(hire, leave);
  const monthsBefore =
    leaveYear > hireYear ? tenure(hire, new Date(leaveYear - 1, 11, 31)).totalMonths : 0;
  const monthly = Math.max(0, monthlyEarned(totalMonths, missed) - monthlyEarned(monthsBefore, missed));
  const anniv = [];
  for (let k = 1; k <= doneYears; k++) {
    const date = addMonths(hire, k * 12);
    if (date.getFullYear() === leaveYear) anniv.push({ k, date, days: tableDaysFor(k) });
  }
  const annivTotal = monthly + anniv.reduce((s, a) => s + a.days, 0);

  // 앱 부여 — 퇴사 연도분 (이월 월차는 지난해 발생분이라 제외)
  const rApp = calcAccrued(hireDateStr, leaveYear, leave, 0, missed, hpd);
  const appYears = [{ year: leaveYear, days: Math.round((rApp.accrued - rApp.carry) * 100) / 100 }];
  const appTotal = appYears[0].days;
  const diff = Math.round((annivTotal - appTotal) * 100) / 100;

  // 퇴사 연도 현재 잔여 (앱 기준)
  const prevUsed = usedHours(logsInYear(logs, leaveYear - 1), hpd);
  const cur = calcAccrued(hireDateStr, leaveYear, leave, prevUsed, missed, hpd);
  const curLogs = logsInYear(logs, leaveYear).filter((l) => (l.date || "") <= leaveDateStr);
  const usedDays = usedHours(curLogs, hpd) / hpd;
  const remaining = Math.max(cur.accrued - usedDays, 0);

  // 퇴사 달까지 6시간(1일)이 안 채워져 공제되지 않고 남은 결근 시간
  const abs = calcAbsence(logsInYear(logs, leaveYear), cur.accrued, leaveDateStr.slice(0, 7), hpd);

  return {
    monthly, anniv, annivTotal, appYears, appTotal,
    shortfall: Math.max(diff, 0), surplus: Math.max(-diff, 0),
    leaveYear, remaining, usedDays, carryAbsenceHours: abs.carryOut,
  };
}

const seedWorkers = () => {
  const today = new Date();
  const y = today.getFullYear();
  const mk = (name, dept, hireYearsAgo, hireMonth, hireDay) => ({
    id: uid(),
    name,
    dept,
    hireDate: `${y - hireYearsAgo}-${pad2(hireMonth)}-${pad2(hireDay)}`,
  });
  return [
    mk("김O훈", "조립1팀", 4, 3, 15),
    mk("이O영", "조립1팀", 2, 7, 1),
    mk("박O수", "포장팀", 0, today.getMonth() + 1 > 6 ? 2 : 1, 10), // 1년 미만
    mk("최O진", "조립2팀", 6, 9, 20),
    mk("정O아", "포장팀", 1, 11, 5),
    mk("한O민", "조립2팀", 3, 4, 28),
  ];
};

const seedLogs = (workers) => {
  const logs = {};
  workers.forEach((w, i) => {
    logs[w.id] = [];
  });
  // 몇 명에게만 샘플 사용 기록 부여 (1시간 단위, 6시간 = 1일)
  if (workers[0]) logs[workers[0].id] = [
    { id: uid(), date: `${new Date().getFullYear()}-03-04`, hours: 6, note: "개인 사유" },
    { id: uid(), date: `${new Date().getFullYear()}-05-02`, hours: 4, note: "병원 진료" },
  ];
  if (workers[1]) logs[workers[1].id] = [
    { id: uid(), date: `${new Date().getFullYear()}-02-14`, hours: 16, note: "가족 행사" },
  ];
  if (workers[3]) logs[workers[3].id] = [
    { id: uid(), date: `${new Date().getFullYear()}-01-10`, hours: 6, note: "" },
    { id: uid(), date: `${new Date().getFullYear()}-04-22`, hours: 3, note: "" },
    { id: uid(), date: `${new Date().getFullYear()}-06-18`, hours: 6, note: "" },
  ];
  return logs;
};

export default function LeaveLedger() {
  const [workers, setWorkers] = useState(null);
  const [logs, setLogs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [editingWorker, setEditingWorker] = useState(false);
  const [confirmDeleteWorker, setConfirmDeleteWorker] = useState(false);
  const [showAddWorker, setShowAddWorker] = useState(false);
  const [showAddLog, setShowAddLog] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [selectedDept, setSelectedDept] = useState("전체");
  const [selectedStatus, setSelectedStatus] = useState("전체");
  const [absMonth, setAbsMonth] = useState(() => toISO(new Date()).slice(0, 7));
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [sharedMode, setSharedMode] = useState(false);
  const [showShareConfirm, setShowShareConfirm] = useState(false);
  const [showSettle, setShowSettle] = useState(false);
  const [settleDate, setSettleDate] = useState(() => toISO(new Date()));

  const today = useMemo(() => new Date(), []);

  useEffect(() => {
    setEditingWorker(false);
    setConfirmDeleteWorker(false);
    setShowSettle(false);
  }, [selectedId]);

  // 초기 로드
  useEffect(() => {
    (async () => {
      try {
        const res = await window.storage.get(STORAGE_KEY);
        if (res && res.value) {
          const parsed = JSON.parse(res.value);
          setWorkers(parsed.workers || []);
          setLogs(parsed.logs || {});
          setSettings({ ...DEFAULT_SETTINGS, ...(parsed.settings || {}) });
        } else {
          const w = seedWorkers();
          setWorkers(w);
          setLogs(seedLogs(w));
        }
      } catch (e) {
        const w = seedWorkers();
        setWorkers(w);
        setLogs(seedLogs(w));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // 저장 (workers/logs 변경 시)
  const persist = useCallback(async (nextWorkers, nextLogs, shared, nextSettings) => {
    try {
      const result = await window.storage.set(
        STORAGE_KEY,
        JSON.stringify({ workers: nextWorkers, logs: nextLogs, settings: nextSettings }),
        shared
      );
      if (!result) setSaveError(true);
      else setSaveError(false);
    } catch (e) {
      setSaveError(true);
    }
  }, []);

  useEffect(() => {
    if (!loading && workers && logs) {
      persist(workers, logs, sharedMode, settings);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers, logs, sharedMode, settings]);

  const rows = useMemo(() => {
    if (!workers) return [];
    const scheduledDays = Number(settings.scheduledDays) > 0 ? Number(settings.scheduledDays) : DEFAULT_SETTINGS.scheduledDays;
    const accruedFor = (w, y) => {
      const asOfY = y >= today.getFullYear() ? today : new Date(y, 11, 31);
      const prevUsed = usedHours(logsInYear(logs?.[w.id], y - 1), hoursPerDay(w.dept));
      return calcAccrued(w.hireDate, y, asOfY, prevUsed, w.missedMonths, hoursPerDay(w.dept));
    };
    return workers.map((w) => {
      const { accrued, basis } = accruedFor(w, year);
      const hpd = hoursPerDay(w.dept);
      const usedH = usedHours(logsInYear(logs?.[w.id], year), hpd);
      const used = usedH / hpd;
      const remainingHours = Math.max(Math.round(accrued * hpd) - usedH, 0); // 잔여를 시간 단위로 (소수 일수 오차 방지)
      const remaining = remainingHours / hpd;
      const usageRate = accrued > 0 ? used / accrued : 0;
      const monthsLeftInYear = 12 - (today.getMonth() + 1);
      const atRisk = year === today.getFullYear() && accrued > 0 && usageRate < 0.3 && monthsLeftInYear <= 3;
      const { years: tenureYears } = tenure(new Date(w.hireDate + "T00:00:00"), today);
      const status = tenureYears < 1 ? "1년 미만 근로인" : "근로인";
      const att = calcAttendance(
        w.hireDate, year - 1, logsInYear(logs?.[w.id], year - 1), accruedFor(w, year - 1).accrued, scheduledDays, hpd
      );
      return { ...w, hpd, accrued, basis, used, usedHours: usedH, remaining, remainingHours, usageRate, atRisk, status, att };
    });
  }, [workers, logs, today, year, settings]);

  const yearOptions = useMemo(() => {
    const cur = today.getFullYear();
    const hireYears = (workers || []).map((w) => Number((w.hireDate || "").slice(0, 4)) || cur);
    const minY = Math.min(cur, ...hireYears);
    const arr = [];
    for (let y = cur; y >= minY; y--) arr.push(y);
    return arr;
  }, [workers, today]);

  const changeYear = (y) => {
    setYear(y);
    setAbsMonth(y === today.getFullYear() ? toISO(today).slice(0, 7) : `${y}-12`);
  };

  const depts = useMemo(() => {
    const set = new Set(rows.map((r) => r.dept));
    return ["전체", ...Array.from(set)];
  }, [rows]);

  const statuses = ["전체", "근로인", "1년 미만 근로인"];

  const filteredRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          (selectedDept === "전체" || r.dept === selectedDept) &&
          (selectedStatus === "전체" || r.status === selectedStatus)
      ),
    [rows, selectedDept, selectedStatus]
  );

  const totals = useMemo(() => {
    const totalAccrued = filteredRows.reduce((s, r) => s + r.accrued, 0);
    const totalUsed = filteredRows.reduce((s, r) => s + r.used, 0);
    const avgRate = filteredRows.length
      ? filteredRows.reduce((s, r) => s + r.usageRate, 0) / filteredRows.length
      : 0;
    const atRiskCount = filteredRows.filter((r) => r.atRisk).length;
    const lowAttCount = filteredRows.filter((r) => r.att && r.att.below).length;
    return { totalAccrued, totalUsed, avgRate, atRiskCount, lowAttCount };
  }, [filteredRows]);

  const chartData = useMemo(
    () =>
      [...filteredRows]
        .sort((a, b) => b.remaining - a.remaining)
        .map((r) => ({ name: r.name, 잔여: Math.round(r.remaining * 10) / 10, atRisk: r.atRisk })),
    [filteredRows]
  );

  // 결근 공제 현황 (선택한 달 기준, 현재 필터가 적용된 인원만)
  const absenceRows = useMemo(
    () =>
      filteredRows
        .map((r) => ({ ...r, abs: calcAbsence(logsInYear(logs?.[r.id], year), r.accrued, absMonth, r.hpd) }))
        .filter((r) => r.abs.cumThrough > 0 || r.abs.monthExcess > 0),
    [filteredRows, logs, absMonth, year]
  );

  const absenceTotals = useMemo(
    () => ({
      people: absenceRows.filter((r) => r.abs.deductDays > 0).length,
      days: absenceRows.reduce((s, r) => s + r.abs.deductDays, 0),
    }),
    [absenceRows]
  );

  const selected = rows.find((r) => r.id === selectedId) || null;
  const selectedAbs = selected
    ? calcAbsence(logsInYear(logs?.[selected.id], year), selected.accrued, absMonth, selected.hpd)
    : null;
  const selectedYearLogs = selected ? logsInYear(logs?.[selected.id], year) : [];
  // 월차가 발생하는 입사 후 1~11개월차 목록 (입사 연도와 그 다음 해에 보여줌)
  const monthlyPeriods = (() => {
    if (!selected) return [];
    const hire = new Date(selected.hireDate + "T00:00:00");
    const hy = hire.getFullYear();
    if (year < hy || year > hy + 1) return [];
    const asOfY = year >= today.getFullYear() ? today : new Date(year, 11, 31);
    const n = Math.min(11, tenure(hire, asOfY).totalMonths);
    const arr = [];
    for (let k = 1; k <= n; k++) {
      const start = addMonths(hire, k - 1);
      const end = addMonths(hire, k);
      end.setDate(end.getDate() - 1);
      arr.push({ k, start, end, missed: (selected.missedMonths || []).includes(k) });
    }
    return arr;
  })();
  const settlement =
    selected && showSettle && settleDate
      ? calcSettlement(selected.hireDate, settleDate, logs?.[selected.id], selected.missedMonths, selected.hpd)
      : null;
  // 사용 기록마다 "그 기록을 사용한 직후(그 시점) 남은 연차" — 날짜순으로 누적해서 계산
  const logBalance = (() => {
    if (!selected) return {};
    const hpd = selected.hpd;
    const prevUsed = usedHours(logsInYear(logs?.[selected.id], year - 1), hpd);
    const sorted = selectedYearLogs
      .map((l, i) => ({ l, i }))
      .filter((x) => logType(x.l) === "annual")
      .sort((a, b) => (a.l.date < b.l.date ? -1 : a.l.date > b.l.date ? 1 : a.i - b.i));
    let cum = 0;
    const out = {};
    sorted.forEach(({ l }) => {
      cum += logHours(l, hpd);
      const asOf = new Date((l.date || "") + "T00:00:00");
      const acc = isNaN(asOf)
        ? selected.accrued
        : calcAccrued(selected.hireDate, year, asOf, prevUsed, selected.missedMonths, hpd).accrued;
      const limitH = Math.round(acc * hpd);
      out[l.id] = { left: Math.max(limitH - cum, 0), over: Math.max(cum - limitH, 0) };
    });
    return out;
  })();
  const selectedOther = selected
    ? ["paidSick", "unpaidSick", "official"]
        .map((k) => ({ k, h: sumByType(selectedYearLogs, k, selected.hpd) }))
        .filter((x) => x.h > 0)
    : [];

  const addWorker = (data) => {
    const w = { id: uid(), ...data };
    const nextWorkers = [...(workers || []), w];
    const nextLogs = { ...(logs || {}), [w.id]: [] };
    setWorkers(nextWorkers);
    setLogs(nextLogs);
    setShowAddWorker(false);
  };

  const updateWorker = (id, data) => {
    setWorkers((workers || []).map((w) => (w.id === id ? { ...w, ...data } : w)));
    setEditingWorker(false);
  };

  // 월차 만근 여부 토글: k개월차를 미만근 목록에 넣거나 뺌
  const toggleMissedMonth = (workerId, k) => {
    setWorkers((workers || []).map((w) => {
      if (w.id !== workerId) return w;
      const cur = w.missedMonths || [];
      const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k].sort((a, b) => a - b);
      return { ...w, missedMonths: next };
    }));
  };

  const removeWorker = (id) => {
    setWorkers((workers || []).filter((w) => w.id !== id));
    const nextLogs = { ...(logs || {}) };
    delete nextLogs[id];
    setLogs(nextLogs);
    setSelectedId(null);
    setConfirmDeleteWorker(false);
  };

  const addLog = (workerId, entry) => {
    const nextLogs = { ...(logs || {}) };
    const entries = Array.isArray(entry) ? entry : [entry];
    nextLogs[workerId] = [...(nextLogs[workerId] || []), ...entries.map((e) => ({ id: uid(), ...e }))];
    setLogs(nextLogs);
    setShowAddLog(false);
  };

  const removeLog = (workerId, logId) => {
    const nextLogs = { ...(logs || {}) };
    nextLogs[workerId] = (nextLogs[workerId] || []).filter((l) => l.id !== logId);
    setLogs(nextLogs);
  };

  const switchMode = async (nextShared) => {
    setLoading(true);
    try {
      const res = await window.storage.get(STORAGE_KEY, nextShared);
      if (res && res.value) {
        const parsed = JSON.parse(res.value);
        setWorkers(parsed.workers || []);
        setLogs(parsed.logs || {});
        setSettings({ ...DEFAULT_SETTINGS, ...(parsed.settings || {}) });
      } else if (nextShared) {
        // 공유 저장소가 비어있으면 현재 데이터를 그대로 복사해 시작
        await window.storage.set(STORAGE_KEY, JSON.stringify({ workers, logs, settings }), true);
      } else {
        const w = seedWorkers();
        setWorkers(w);
        setLogs(seedLogs(w));
      }
    } catch (e) {
      setSaveError(true);
    } finally {
      setSharedMode(nextShared);
      setLoading(false);
    }
  };

  const handleShareToggle = () => {
    if (!sharedMode) setShowShareConfirm(true);
    else switchMode(false);
  };

  const confirmShare = () => {
    setShowShareConfirm(false);
    switchMode(true);
  };

  const exportExcel = () => {
    const data = filteredRows.map((r) => ({
      이름: r.name,
      소속: r.dept,
      구분: r.status,
      입사일: r.hireDate,
      부여일수: Number(r.accrued.toFixed(2)),
      사용시간: r.usedHours,
      사용일수: Number(r.used.toFixed(2)),
      "유급병가(시간)": sumByType(logsInYear(logs?.[r.id], year), "paidSick"),
      "무급병가(시간)": sumByType(logsInYear(logs?.[r.id], year), "unpaidSick"),
      "공가(시간)": sumByType(logsInYear(logs?.[r.id], year), "official"),
      잔여일수: Number(r.remaining.toFixed(2)),
      "잔여(일·시간)": fmtDH(r.remainingHours, r.hpd),
      "잔여(시간)": r.remainingHours,
      소진율: `${Math.round(r.usageRate * 100)}%`,
      전년도출근율: r.att ? `${(r.att.rate * 100).toFixed(1)}%` : "-",
      "출근율 80% 미만": r.att ? (r.att.below ? "예" : "아니오") : "-",
      비고: r.basis,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 10 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 8 }, { wch: 12 }, { wch: 8 }, { wch: 8 }, { wch: 12 }, { wch: 14 }, { wch: 40 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "연차현황");
    const filename = `연차현황_${year}년_${selectedDept}_${toISO(today)}.xlsx`;
    XLSX.writeFile(wb, filename);
  };

  const exportAbsenceExcel = () => {
    const data = absenceRows.map((r) => ({
      이름: r.name,
      소속: r.dept,
      "전월 이월(시간)": r.abs.carryIn,
      "이번 달 결근(시간)": r.abs.monthExcess,
      "누적 결근(시간)": r.abs.cumThrough,
      "이번 달 공제(일)": r.abs.deductDays,
      "다음 달 이월(시간)": r.abs.carryOut,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 10 }, { wch: 10 }, { wch: 14 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `${absMonth} 결근공제`);
    XLSX.writeFile(wb, `결근공제_${absMonth}.xlsx`);
  };

  if (loading) {
    return (
      <div style={{ ...styles.wrap, ...styles.center }}>
        <div style={{ color: "var(--ink-soft)", fontFamily: "var(--font-body)" }}>
          연차 원장을 불러오는 중…
        </div>
        <StyleBlock />
      </div>
    );
  }

  return (
    <div style={styles.wrap}>
      <StyleBlock />

      {/* Header */}
      <header style={styles.header}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <BookOpen size={22} color="#EAEFEC" strokeWidth={1.75} />
          <div>
            <div style={styles.headerTitle}>연차 원장</div>
            <div style={styles.headerSub}>세종장애인보호작업장 · 연차 관리</div>
          </div>
        </div>
        <div style={styles.headerDate}>{fmtDate(today)} 기준</div>
      </header>

      {/* Summary strip */}
      <section style={styles.statGrid}>
        <StatCard label="전체 인원" value={`${rows.length}명`} />
        <StatCard label="총 부여 연차" value={fmtDays(totals.totalAccrued)} />
        <StatCard label="총 사용 연차" value={`${totals.totalUsed.toFixed(1)}일`} />
        <StatCard
          label="평균 소진율"
          value={`${Math.round(totals.avgRate * 100)}%`}
          accent={totals.avgRate < 0.4}
        />
      </section>

      {totals.atRiskCount > 0 && (
        <div style={styles.alertBanner}>
          <AlertTriangle size={16} color="#8A6414" strokeWidth={2} style={{ flexShrink: 0 }} />
          <span>
            소진율이 낮아 연차 소멸이 우려되는 인원이{" "}
            <strong>{totals.atRiskCount}명</strong> 있어요. 아래 목록에서 확인하세요.
          </span>
        </div>
      )}

      {totals.lowAttCount > 0 && (
        <div style={{ ...styles.alertBanner, background: "#F3E4E1", color: "#7A3529", border: "1px solid #E3C7C0" }}>
          <AlertTriangle size={16} color="#7A3529" strokeWidth={2} style={{ flexShrink: 0 }} />
          <span>
            전년도({year - 1}년) 출근율이 80% 미만으로 계산된 인원이{" "}
            <strong>{totals.lowAttCount}명</strong> 있어요. 해당 인원의 연차 부여 기준을 확인하세요.
          </span>
        </div>
      )}

      {saveError && (
        <div style={{ ...styles.alertBanner, background: "#F3E4E1", color: "#7A3529" }}>
          <span>저장에 실패했어요. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.</span>
        </div>
      )}

      {/* Controls: 부서 필터 · 근속 구분 · 엑셀 내보내기 · 공유 모드 */}
      <section style={styles.controlsRow}>
        <div style={styles.chipRow}>
          {depts.map((d) => (
            <button
              key={d}
              style={{ ...styles.chip, ...(selectedDept === d ? styles.chipActive : {}) }}
              onClick={() => setSelectedDept(d)}
            >
              {d}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <button style={styles.iconTextBtn} onClick={exportExcel}>
            <Download size={13} strokeWidth={2.5} /> 엑셀
          </button>
          <button
            style={{ ...styles.iconTextBtn, ...(sharedMode ? styles.iconTextBtnActive : {}) }}
            onClick={handleShareToggle}
          >
            <Share2 size={13} strokeWidth={2.5} /> {sharedMode ? "공유중" : "공유"}
          </button>
        </div>
      </section>

      <section style={{ ...styles.controlsRow, margin: "8px 16px 0" }}>
        <div style={styles.chipRow}>
          {statuses.map((s) => (
            <button
              key={s}
              style={{
                ...styles.chip,
                ...(selectedStatus === s ? styles.chipActiveAlt : {}),
              }}
              onClick={() => setSelectedStatus(s)}
            >
              {s}
            </button>
          ))}
        </div>
        <select
          value={year}
          onChange={(e) => changeYear(Number(e.target.value))}
          style={{ ...styles.chip, paddingRight: 6 }}
          aria-label="기준 연도"
        >
          {yearOptions.map((y) => (
            <option key={y} value={y}>{y}년 (회계연도)</option>
          ))}
        </select>
      </section>

      {/* Chart */}
      <section style={styles.card}>
        <div style={styles.cardTitle}>인원별 잔여 연차</div>
        <div style={{ width: "100%", height: Math.max(rows.length * 34, 120) }}>
          <ResponsiveContainer>
            <BarChart data={chartData} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
              <CartesianGrid horizontal={false} stroke="#C9D2CC" />
              <XAxis type="number" tick={{ fontSize: 11, fill: "#5B6663" }} axisLine={{ stroke: "#C9D2CC" }} />
              <YAxis
                type="category"
                dataKey="name"
                width={54}
                tick={{ fontSize: 12, fill: "#1E2A28", fontFamily: "var(--font-body)" }}
                axisLine={{ stroke: "#C9D2CC" }}
              />
              <Tooltip
                formatter={(v) => [`${v}일`, "잔여"]}
                contentStyle={{ fontFamily: "var(--font-body)", fontSize: 12, borderRadius: 6, border: "1px solid #C9D2CC" }}
              />
              <Bar dataKey="잔여" radius={[0, 3, 3, 0]} barSize={16}>
                {chartData.map((d, i) => (
                  <Cell key={i} fill={d.atRisk ? "#C99A2E" : "#2F6F62"} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Ledger list */}
      <section style={styles.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
          <div style={styles.cardTitle}>근로자별 연차 현황</div>
          <button style={styles.addBtn} onClick={() => setShowAddWorker(true)}>
            <Plus size={14} strokeWidth={2.5} /> 인원 추가
          </button>
        </div>

        <div>
          {filteredRows.map((r) => (
            <div key={r.id} style={styles.ledgerRow} onClick={() => setSelectedId(r.id)}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={styles.rowNameLine}>
                  <span style={styles.rowName}>{r.name}</span>
                  <span style={styles.rowDept}>{r.dept}</span>
                  <span style={r.status === "1년 미만 근로인" ? styles.newTag : styles.regularTag}>
                    {r.status === "1년 미만 근로인" ? "1년 미만" : "근로인"}
                  </span>
                  {r.atRisk && <span style={styles.riskTag}>소멸 임박</span>}
                  {r.att && r.att.below && <span style={styles.lowAttTag}>출근율 80%↓</span>}
                </div>
                <PassbookBar used={r.used} accrued={r.accrued} />
              </div>
              <div style={styles.rowNums}>
                <div style={styles.rowRemaining}>{fmtDH(r.remainingHours, r.hpd)}<span style={styles.rowUnit}> 잔여</span></div>
                <div style={styles.rowSub}>{r.usedHours}시간 사용 · {fmtDays(r.accrued, r.hpd)} 부여</div>
              </div>
              <ChevronRight size={16} color="#8A968F" style={{ flexShrink: 0 }} />
            </div>
          ))}
          {filteredRows.length === 0 && (
            <div style={{ padding: "24px 4px", color: "var(--ink-soft)", fontSize: 13 }}>
              해당 조건의 인원이 없어요.
            </div>
          )}
        </div>
      </section>

      {/* 결근 공제 현황 */}
      <section style={styles.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
          <div style={styles.cardTitle}>결근 공제 (연차 초과분)</div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="month"
              value={absMonth}
              min={`${year}-01`}
              max={`${year}-12`}
              onChange={(e) => e.target.value && e.target.value.startsWith(`${year}-`) && setAbsMonth(e.target.value)}
              style={{ ...styles.input, width: "auto", padding: "5px 8px", fontSize: 12.5 }}
            />
            <button style={styles.iconTextBtn} onClick={exportAbsenceExcel}>
              <Download size={13} strokeWidth={2.5} /> 엑셀
            </button>
          </div>
        </div>

        <div style={styles.absSummary}>
          <span>{absMonth.replace("-", "년 ")}월 공제 대상 <strong>{absenceTotals.people}명</strong></span>
          <span>총 공제 <strong>{absenceTotals.days}일</strong></span>
        </div>

        <div>
          {absenceRows.map((r) => (
            <div key={r.id} style={styles.absRow} onClick={() => setSelectedId(r.id)}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={styles.rowName}>{r.name} <span style={styles.rowDept}>{r.dept}</span></div>
                <div style={styles.absDetail}>
                  이번 달 결근 {fmtDH(r.abs.monthExcess, r.hpd)}
                  {r.abs.carryIn > 0 && ` · 전월 이월 ${r.abs.carryIn}시간`}
                </div>
                <div style={styles.absDetail}>
                  누적 {fmtDH(r.abs.cumThrough, r.hpd)}
                  {r.abs.carryOut > 0 && ` · 다음 달 이월 ${r.abs.carryOut}시간`}
                </div>
              </div>
              <div style={r.abs.deductDays > 0 ? styles.absDeduct : styles.absDeductZero}>
                {r.abs.deductDays > 0 ? `${r.abs.deductDays}일 공제` : "공제 없음"}
              </div>
            </div>
          ))}
          {absenceRows.length === 0 && (
            <div style={{ padding: "16px 4px", color: "var(--ink-soft)", fontSize: 13, lineHeight: 1.6 }}>
              이 달까지 연차를 초과한 인원이 없어요.
            </div>
          )}
        </div>
        <div style={{ ...styles.footNote, padding: "10px 2px 4px" }}>
          부여 연차를 모두 쓴 뒤의 사용 시간을 결근으로 보고, 누적 1일 분량(근로인 {HOURS_PER_DAY}시간, 소속이 '종사자'면 {STAFF_HOURS_PER_DAY}시간)이 채워질 때마다 1일씩 공제합니다.
          1일이 안 되는 시간은 다음 달로 이월돼요. 회계연도(1.1~12.31)마다 새로 계산하고 연말 이월은 없어요. 무급병가도 같은 방식으로 공제하고, 유급병가·공가는 연차 차감과 공제 없이 출근으로 처리해요.
        </div>
      </section>

      {/* 설정 */}
      <section style={styles.card}>
        <div style={styles.cardTitle}>설정</div>
        <Field label="연간 소정근로일수 (전년도 출근율 계산에 사용 · 휴일 제외, 주 5일 근무면 보통 240~250일)">
          <input
            type="number"
            min="1"
            max="366"
            step="1"
            style={styles.input}
            value={settings.scheduledDays}
            onChange={(e) =>
              setSettings({ ...settings, scheduledDays: e.target.value === "" ? "" : Number(e.target.value) })
            }
          />
        </Field>
      </section>

      <div style={styles.footNote}>
        * 연차는 회계연도(1.1~12.31) 기준입니다. 입사 연도는 월차(월 1일, 최대 11일, 쓰지 않은 월차는 다음 해로 이월), 입사 다음 해 1.1에 근속 1년 미만이면 비례연차(올림)에 월차를 더해서, 그 외는 근속년수표를 따릅니다. 월차는 상세 화면에서 만근하지 못한 달을 '미만근'으로 표시하면 그 달은 제외돼요. 전년도 출근율은 앱에 기록된 연차 초과 결근만으로 계산한 추정치이니, 세부 사항은 실제 근태·급여 자료와 대조해 확인하세요.
      </div>

      {/* Detail modal */}
      {selected && (
        <Modal onClose={() => setSelectedId(null)}>
          <div style={styles.modalTitle}>{selected.name}</div>
          <div style={styles.modalSub}>{selected.dept} · 입사 {selected.hireDate} · {selected.status}</div>

          {editingWorker ? (
            <AddWorkerForm
              initial={selected}
              submitLabel="저장"
              onSubmit={(data) => updateWorker(selected.id, data)}
              onCancel={() => setEditingWorker(false)}
            />
          ) : (
            <>
              <div style={styles.actionRow}>
                <button style={styles.smallActionBtn} onClick={() => setEditingWorker(true)}>
                  <Pencil size={13} strokeWidth={2.25} /> 정보 수정
                </button>
                <button style={styles.smallActionBtnDanger} onClick={() => setConfirmDeleteWorker(true)}>
                  <Trash2 size={13} strokeWidth={2.25} /> 인원 삭제
                </button>
              </div>

              {confirmDeleteWorker && (
                <div style={styles.confirmBar}>
                  <span>정말 삭제할까요? 사용 기록도 함께 사라져요.</span>
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button style={styles.btnGhostSmall} onClick={() => setConfirmDeleteWorker(false)}>취소</button>
                    <button style={styles.btnDangerSmall} onClick={() => removeWorker(selected.id)}>삭제</button>
                  </div>
                </div>
              )}

              <div style={styles.detailStatRow}>
                <DetailStat label="부여" value={fmtDays(selected.accrued, selected.hpd)} />
                <DetailStat label="사용" value={`${selected.usedHours}시간`} />
                <DetailStat label="잔여" value={fmtDH(selected.remainingHours, selected.hpd)} strong />
              </div>
              <div style={styles.basisLine}>{selected.basis} · {selected.hpd}시간 = 1일로 환산</div>

              <PassbookBar used={selected.used} accrued={selected.accrued} big />

              {selected.att && (
                <div style={selected.att.below ? styles.absBox : styles.attBox}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>
                    {selected.att.prevYear}년 출근율 {(selected.att.rate * 100).toFixed(1)}% · {selected.att.below ? "80% 미만" : "80% 이상"}
                  </div>
                  <div>소정근로일 {selected.att.sched}일 중 결근 {selected.att.absentDays.toFixed(1)}일 (연차 초과분 기준)</div>
                  {selected.att.below && (
                    <div>법정 연차 대신 월 개근 시 1일씩만 발생하는 대상일 수 있어요. 부여 일수에는 자동 반영하지 않았어요.</div>
                  )}
                </div>
              )}

              {monthlyPeriods.length > 0 && (
                <div style={styles.monthBox}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>월차 만근 여부 (입사 후 1년 미만 기간)</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-soft)", marginBottom: 6, lineHeight: 1.5 }}>
                    만근하지 못한 달은 '미만근'으로 바꿔 주세요. 그 달의 월차 1일이 발생하지 않아요.
                  </div>
                  {monthlyPeriods.map((p) => (
                    <div key={p.k} style={styles.monthRow}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ fontWeight: 600 }}>{p.k}개월차</span>
                        <span style={styles.monthRange}>{fmtDate(p.start)}~{fmtDate(p.end)}</span>
                      </div>
                      <button
                        style={p.missed ? styles.monthMissed : styles.monthFull}
                        onClick={() => toggleMissedMonth(selected.id, p.k)}
                      >
                        {p.missed ? "미만근" : "만근"}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {selectedOther.length > 0 && (
                <div style={styles.attBox}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>병가·공가 사용 ({year}년)</div>
                  <div>{selectedOther.map((x) => `${LEAVE_TYPES[x.k].label} ${fmtDH(x.h, selected.hpd)}`).join(" · ")}</div>
                </div>
              )}

              {selectedAbs && selectedAbs.totalExcess > 0 && (
                <div style={styles.absBox}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>연차 초과·무급병가(결근) 누적 {fmtDH(selectedAbs.totalExcess, selected.hpd)}</div>
                  <div>
                    전체 공제 {Math.floor(selectedAbs.totalExcess / selected.hpd)}일 · 이월 {selectedAbs.totalExcess % selected.hpd}시간
                  </div>
                </div>
              )}

              <div style={{ marginTop: 14 }}>
                <button
                  style={styles.smallActionBtn}
                  onClick={() => setShowSettle(!showSettle)}
                >
                  {showSettle ? "퇴사 정산 확인 닫기" : "퇴사 정산 확인"}
                </button>
              </div>

              {showSettle && (
                <div style={styles.monthBox}>
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>퇴사 정산 확인 (입사일 기준과 비교)</div>
                  <Field label="퇴사일">
                    <input
                      type="date"
                      style={styles.input}
                      value={settleDate}
                      onChange={(e) => setSettleDate(e.target.value)}
                    />
                  </Field>

                  {!settlement && (
                    <div style={{ color: "var(--ink-soft)", marginTop: 8 }}>
                      퇴사일은 입사일({selected.hireDate}) 이후로 입력해 주세요.
                    </div>
                  )}

                  {settlement && (
                    <>
                      <div style={styles.settleHead}>입사일 기준 {settlement.leaveYear}년 발생 연차</div>
                      <div style={styles.settleLine}>
                        <span>{settlement.leaveYear}년 발생 월차 (1년 미만 기간)</span>
                        <span>{settlement.monthly}일</span>
                      </div>
                      {settlement.anniv.map((a) => (
                        <div key={a.k} style={styles.settleLine}>
                          <span>{a.k}주년 ({fmtDate(a.date)})</span>
                          <span>{a.days}일</span>
                        </div>
                      ))}
                      <div style={styles.settleSum}>
                        <span>합계</span>
                        <span>{settlement.annivTotal}일</span>
                      </div>

                      <div style={styles.settleHead}>앱이 {settlement.leaveYear}년에 부여한 연차 (회계연도 기준)</div>
                      {settlement.appYears.map((a) => (
                        <div key={a.year} style={styles.settleLine}>
                          <span>{a.year}년</span>
                          <span>{fmtDays(a.days, selected.hpd)}</span>
                        </div>
                      ))}
                      <div style={styles.settleSum}>
                        <span>합계 (지난해 이월 월차 제외)</span>
                        <span>{fmtDays(settlement.appTotal, selected.hpd)}</span>
                      </div>

                      <div style={settlement.shortfall > 0 ? styles.absBox : styles.attBox}>
                        {settlement.shortfall > 0 ? (
                          <>
                            <div style={{ fontWeight: 600 }}>
                              입사일 기준보다 {fmtDays(settlement.shortfall, selected.hpd)} 부족해요
                            </div>
                            <div>
                              근속 1년이 지난 뒤 그해 12월 31일 전에 퇴사해서, 입사일 기준 연차는 이미 생겼지만 앱은 아직 비례연차만 부여한 상태예요.
                            </div>
                          </>
                        ) : (
                          <>
                            <div style={{ fontWeight: 600 }}>부족한 연차가 없어요</div>
                            <div>
                              앱이 부여한 연차가 입사일 기준과 같거나 더 많아요
                              {settlement.surplus > 0 ? ` (앱이 ${fmtDays(settlement.surplus, selected.hpd)} 더 부여).` : "."}
                            </div>
                          </>
                        )}
                      </div>

                      <div style={styles.settleHead}>{settlement.leaveYear}년 잔여 (퇴사일 기준)</div>
                      <div style={styles.settleLine}>
                        <span>앱 기준 잔여 (사용 {fmtDays(settlement.usedDays, selected.hpd)})</span>
                        <span>{fmtDays(settlement.remaining, selected.hpd)}</span>
                      </div>
                      <div style={styles.settleLine}>
                        <span>부족분 더하면 (입사일 기준 잔여)</span>
                        <span style={{ fontWeight: 700 }}>{fmtDays(settlement.remaining + settlement.shortfall, selected.hpd)}</span>
                      </div>

                      {settlement.carryAbsenceHours > 0 && (
                        <div style={{ ...styles.attBox, marginTop: 10 }}>
                          결근 공제에서 1일 분량이 안 채워져 이월된 {settlement.carryAbsenceHours}시간이 남아 있어요. 마지막 급여 정산 때 어떻게 처리할지 확인하세요.
                        </div>
                      )}

                      <div style={styles.settleNote}>
                        * 지난 연도에 생긴 차이는 연말에 소멸한 것으로 보고 비교하지 않았어요. 부족분과 잔여 연차의 수당 지급 여부는 사용촉진 이행 여부, 근로계약·취업규칙에 따라 달라질 수 있어요. 사용촉진은 이미 부여된 연차가 대상이라 아직 부여되지 않은 부족분은 해당이 안 될 수 있으니, 노무사 등에게 확인하세요.
                      </div>
                    </>
                  )}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 18, marginBottom: 6 }}>
                <div style={styles.cardTitleSmall}>사용 내역 ({year}년)</div>
                <button style={styles.addBtnSmall} onClick={() => setShowAddLog(true)}>
                  <Plus size={13} strokeWidth={2.5} /> 사용 등록
                </button>
              </div>

              <div>
                {selectedYearLogs.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).map((l) => (
                  <div key={l.id} style={styles.logRow}>
                    <CalendarDays size={14} color="#5B6663" style={{ flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={styles.logDate}>
                        {l.date}
                        {logType(l) !== "annual" && <span style={styles.typeTag}>{LEAVE_TYPES[logType(l)].label}</span>}
                      </div>
                      {l.note && <div style={styles.logNote}>{l.note}</div>}
                      {logBalance[l.id] && (
                        <div style={logBalance[l.id].over > 0 ? styles.logBalOver : styles.logBal}>
                          {logBalance[l.id].over > 0
                            ? `이 시점 잔여 0 · 초과 ${fmtDH(logBalance[l.id].over, selected.hpd)} (결근 처리)`
                            : `이 시점 잔여 ${fmtDH(logBalance[l.id].left, selected.hpd)}`}
                        </div>
                      )}
                    </div>
                    <div style={styles.logDays}>{l.hours ?? (l.days || 0) * selected.hpd}시간</div>
                    <button style={styles.iconBtnGhost} onClick={() => removeLog(selected.id, l.id)} aria-label="삭제">
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {selectedYearLogs.length === 0 && (
                  <div style={{ color: "var(--ink-soft)", fontSize: 13, padding: "10px 0" }}>
                    아직 사용 기록이 없어요.
                  </div>
                )}
              </div>
            </>
          )}
        </Modal>
      )}

      {/* Add worker modal */}
      {showAddWorker && (
        <Modal onClose={() => setShowAddWorker(false)}>
          <div style={styles.modalTitle}>인원 추가</div>
          <AddWorkerForm onSubmit={addWorker} onCancel={() => setShowAddWorker(false)} />
        </Modal>
      )}

      {/* Add log modal */}
      {showAddLog && selected && (
        <Modal onClose={() => setShowAddLog(false)}>
          <div style={styles.modalTitle}>{selected.name} · 연차 사용 등록</div>
          <AddLogForm
            hpd={selected.hpd}
            onSubmit={(entry) => addLog(selected.id, entry)}
            onCancel={() => setShowAddLog(false)}
          />
        </Modal>
      )}

      {/* Share mode confirm */}
      {showShareConfirm && (
        <Modal onClose={() => setShowShareConfirm(false)}>
          <div style={styles.modalTitle}>공유 모드로 전환할까요?</div>
          <p style={{ fontSize: 13, color: "var(--ink-soft)", lineHeight: 1.65, marginTop: 10 }}>
            공유 모드를 켜면 이 화면에 접속하는 모든 사람이 근로자 명단과 연차 사용 내역을 함께 보고
            수정할 수 있어요. 개인정보가 포함된 데이터이니, 이 링크는 신뢰할 수 있는 관리자끼리만
            공유하는 걸 권장해요.
          </p>
          <div style={styles.formActions}>
            <button style={styles.btnGhost} onClick={() => setShowShareConfirm(false)}>취소</button>
            <button style={styles.btnPrimary} onClick={confirmShare}>공유 모드 켜기</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------------- Sub components ---------------- */

function StatCard({ label, value, accent }) {
  return (
    <div style={styles.statCard}>
      <div style={styles.statLabel}>{label}</div>
      <div style={{ ...styles.statValue, color: accent ? "#C99A2E" : "#1E2A28" }}>{value}</div>
    </div>
  );
}

function DetailStat({ label, value, strong }) {
  return (
    <div style={{ textAlign: "center", flex: 1 }}>
      <div style={{ fontSize: 11, color: "var(--ink-soft)", fontFamily: "var(--font-body)" }}>{label}</div>
      <div
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: strong ? 22 : 18,
          fontWeight: strong ? 700 : 500,
          color: strong ? "#2F6F62" : "#1E2A28",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function PassbookBar({ used, accrued, big }) {
  const pct = accrued > 0 ? Math.min((used / accrued) * 100, 100) : 0;
  return (
    <div style={{ marginTop: big ? 14 : 6 }}>
      <div
        style={{
          height: big ? 10 : 6,
          background: "#E1E7E3",
          borderRadius: 4,
          overflow: "hidden",
          border: "1px solid #C9D2CC",
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: "#2F6F62",
            transition: "width 0.4s ease",
          }}
        />
      </div>
    </div>
  );
}

function Modal({ children, onClose }) {
  return (
    <div style={styles.overlay} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <button style={styles.modalClose} onClick={onClose} aria-label="닫기">
          <X size={18} />
        </button>
        {children}
      </div>
    </div>
  );
}

function AddWorkerForm({ onSubmit, onCancel, initial, submitLabel }) {
  const [name, setName] = useState(initial?.name || "");
  const [dept, setDept] = useState(initial?.dept || "");
  const [hireDate, setHireDate] = useState(initial?.hireDate || toISO(new Date()));

  const submit = () => {
    if (!name.trim()) return;
    onSubmit({ name: name.trim(), dept: dept.trim() || "미지정", hireDate });
  };

  return (
    <div style={{ marginTop: 12 }}>
      <Field label="이름">
        <input style={styles.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 김O훈" />
      </Field>
      <Field label="소속 (자유롭게 입력 — 팀명 등. 소속에 '종사자'가 들어가면 1일 8시간, 그 외는 6시간)">
        <input style={styles.input} value={dept} onChange={(e) => setDept(e.target.value)} placeholder="예: 조립1팀" />
      </Field>
      <Field label="입사일">
        <input type="date" style={styles.input} value={hireDate} onChange={(e) => setHireDate(e.target.value)} />
      </Field>
      <div style={styles.formActions}>
        <button style={styles.btnGhost} onClick={onCancel}>취소</button>
        <button style={styles.btnPrimary} onClick={submit}>{submitLabel || "추가"}</button>
      </div>
    </div>
  );
}

function AddLogForm({ onSubmit, onCancel, hpd = HOURS_PER_DAY }) {
  const [date, setDate] = useState(toISO(new Date()));
  const [endDate, setEndDate] = useState("");
  const [skipWeekend, setSkipWeekend] = useState(true);
  const [hours, setHours] = useState(hpd);
  const [note, setNote] = useState("");
  const [type, setType] = useState("annual");

  const isRange = !!endDate && endDate > date;
  const rangeDates = isRange ? expandDates(date, endDate, skipWeekend) : [];
  const endBeforeStart = !!endDate && endDate < date;

  const submit = () => {
    if (!date || endBeforeStart) return;
    if (isRange) {
      if (rangeDates.length === 0) return;
      onSubmit(rangeDates.map((d) => ({ date: d, hours: hpd, type, note: note.trim() })));
      return;
    }
    if (!hours) return;
    onSubmit({ date, hours: Math.round(Number(hours)), type, note: note.trim() });
  };

  return (
    <div style={{ marginTop: 12 }}>
      <Field label="휴가 종류">
        <select style={styles.input} value={type} onChange={(e) => setType(e.target.value)}>
          {Object.entries(LEAVE_TYPES).map(([k, v]) => (
            <option key={k} value={k}>{v.label}</option>
          ))}
        </select>
        <div style={{ fontSize: 11.5, color: "var(--ink-soft)", marginTop: 4, lineHeight: 1.5 }}>
          {LEAVE_TYPES[type].hint}
        </div>
      </Field>
      <Field label="사용일 (시작일)">
        <input type="date" style={styles.input} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="종료일 (며칠 이어서 쓸 때만 입력)">
        <input type="date" style={styles.input} value={endDate} min={date} onChange={(e) => setEndDate(e.target.value)} />
      </Field>
      {endBeforeStart && (
        <div style={{ fontSize: 12, color: "var(--rust)", marginBottom: 8 }}>종료일은 시작일보다 늦어야 해요.</div>
      )}
      {isRange ? (
        <>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, marginBottom: 8 }}>
            <input type="checkbox" checked={skipWeekend} onChange={(e) => setSkipWeekend(e.target.checked)} />
            토·일 제외 (공휴일은 자동으로 빼지 않아요)
          </label>
          <div style={styles.attBox}>
            <div style={{ fontWeight: 600 }}>
              {rangeDates.length}일 × {hpd}시간 = {rangeDates.length * hpd}시간
            </div>
            <div style={{ fontSize: 11.5 }}>날짜별로 하루씩 나뉘어 등록돼요. 잘못 들어간 날은 사용 내역에서 하나씩 지울 수 있어요.</div>
          </div>
        </>
      ) : (
        <Field label={`시간 (1시간 단위, ${hpd}시간 = 1일)`}>
          <input
            type="number"
            min="1"
            step="1"
            style={styles.input}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
        </Field>
      )}
      <Field label="메모 (선택)">
        <input style={styles.input} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 병원 진료" />
      </Field>
      <div style={styles.formActions}>
        <button style={styles.btnGhost} onClick={onCancel}>취소</button>
        <button style={styles.btnPrimary} onClick={submit}>등록</button>
      </div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 4, fontFamily: "var(--font-body)" }}>
        {label}
      </div>
      {children}
    </div>
  );
}

function StyleBlock() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@500;700&family=Noto+Sans+KR:wght@400;500;700&family=IBM+Plex+Mono:wght@500;600&display=swap');
      :root {
        --ink: #1E2A28;
        --ink-soft: #5B6663;
        --paper: #EFF3F1;
        --line: #C9D2CC;
        --jade: #2F6F62;
        --rust: #B4553F;
        --gold: #C99A2E;
        --forest: #16302B;
        --font-display: 'Noto Serif KR', serif;
        --font-body: 'Noto Sans KR', sans-serif;
        --font-mono: 'IBM Plex Mono', monospace;
      }
    `}</style>
  );
}

/* ---------------- Styles ---------------- */

const styles = {
  wrap: {
    background: "var(--paper)",
    minHeight: "100%",
    fontFamily: "var(--font-body)",
    color: "var(--ink)",
    padding: "0 0 24px 0",
    maxWidth: 640,
    margin: "0 auto",
  },
  center: { display: "flex", alignItems: "center", justifyContent: "center", minHeight: 240 },
  header: {
    background: "var(--forest)",
    padding: "18px 16px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderRadius: "0 0 10px 10px",
  },
  headerTitle: { fontFamily: "var(--font-display)", fontWeight: 700, fontSize: 19, color: "#EAEFEC", letterSpacing: 0.2 },
  headerSub: { fontSize: 11.5, color: "#B9C7C1", marginTop: 2 },
  headerDate: { fontFamily: "var(--font-mono)", fontSize: 11, color: "#B9C7C1" },
  statGrid: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 10, padding: "14px 16px 0" },
  statCard: {
    background: "#fff",
    border: "1px solid var(--line)",
    borderRadius: 8,
    padding: "12px 14px",
  },
  statLabel: { fontSize: 11.5, color: "var(--ink-soft)" },
  statValue: { fontFamily: "var(--font-mono)", fontSize: 21, fontWeight: 700, marginTop: 4 },
  alertBanner: {
    margin: "12px 16px 0",
    background: "#F5EED9",
    color: "#6E5314",
    border: "1px solid #E3D2A0",
    borderRadius: 8,
    padding: "10px 12px",
    fontSize: 12.5,
    display: "flex",
    gap: 8,
    alignItems: "flex-start",
    lineHeight: 1.5,
  },
  controlsRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    margin: "12px 16px 0",
    flexWrap: "wrap",
  },
  chipRow: { display: "flex", gap: 6, flexWrap: "wrap" },
  chip: {
    fontSize: 11.5, padding: "5px 10px", borderRadius: 14,
    border: "1px solid var(--line)", background: "#fff", color: "var(--ink-soft)",
    cursor: "pointer", fontFamily: "var(--font-body)",
  },
  chipActive: { background: "var(--forest)", color: "#EAEFEC", borderColor: "var(--forest)" },
  chipActiveAlt: { background: "var(--jade)", color: "#fff", borderColor: "var(--jade)" },
  iconTextBtn: {
    display: "flex", alignItems: "center", gap: 4,
    fontSize: 11.5, padding: "5px 10px", borderRadius: 14,
    border: "1px solid var(--line)", background: "#fff", color: "var(--ink-soft)",
    cursor: "pointer", fontFamily: "var(--font-body)", fontWeight: 500,
  },
  iconTextBtnActive: { background: "var(--jade)", color: "#fff", borderColor: "var(--jade)" },
  card: {
    background: "#fff",
    border: "1px solid var(--line)",
    borderRadius: 10,
    margin: "14px 16px 0",
    padding: "14px 14px 10px",
  },
  cardTitle: { fontFamily: "var(--font-display)", fontWeight: 700, fontSize: 14.5, marginBottom: 10 },
  cardTitleSmall: { fontFamily: "var(--font-display)", fontWeight: 700, fontSize: 13.5 },
  addBtn: {
    display: "flex", alignItems: "center", gap: 4,
    background: "var(--jade)", color: "#fff", border: "none",
    borderRadius: 6, padding: "6px 10px", fontSize: 12, fontFamily: "var(--font-body)",
    cursor: "pointer", fontWeight: 500,
  },
  addBtnSmall: {
    display: "flex", alignItems: "center", gap: 3,
    background: "transparent", color: "var(--jade)", border: "1px solid var(--jade)",
    borderRadius: 6, padding: "4px 8px", fontSize: 11.5, fontFamily: "var(--font-body)",
    cursor: "pointer", fontWeight: 500,
  },
  ledgerRow: {
    display: "flex", alignItems: "center", gap: 10,
    padding: "12px 4px", borderBottom: "1px solid var(--line)",
    cursor: "pointer",
  },
  rowNameLine: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
  rowName: { fontWeight: 700, fontSize: 14 },
  rowDept: { fontSize: 11, color: "var(--ink-soft)" },
  riskTag: {
    fontSize: 10, background: "#F5EED9", color: "#8A6414",
    padding: "1px 6px", borderRadius: 10, fontWeight: 600,
  },
  newTag: {
    fontSize: 10, background: "#E3ECF7", color: "#2C5C86",
    padding: "1px 6px", borderRadius: 10, fontWeight: 600,
  },
  regularTag: {
    fontSize: 10, background: "#E1E7E3", color: "#4A5852",
    padding: "1px 6px", borderRadius: 10, fontWeight: 600,
  },
  rowNums: { textAlign: "right", flexShrink: 0 },
  rowRemaining: { fontFamily: "var(--font-mono)", fontSize: 16, fontWeight: 700, color: "var(--jade)" },
  rowUnit: { fontFamily: "var(--font-body)", fontSize: 10.5, fontWeight: 400, color: "var(--ink-soft)", marginLeft: 2 },
  rowSub: { fontSize: 10.5, color: "var(--ink-soft)", marginTop: 1 },
  footNote: { fontSize: 10.5, color: "var(--ink-soft)", padding: "12px 20px 0", lineHeight: 1.6 },

  overlay: {
    position: "fixed", inset: 0, background: "rgba(22,48,43,0.45)",
    display: "flex", alignItems: "flex-end", justifyContent: "center", zIndex: 50,
  },
  modal: {
    background: "#fff", width: "100%", maxWidth: 480,
    borderRadius: "16px 16px 0 0", padding: "20px 18px 24px",
    maxHeight: "85vh", overflowY: "auto", position: "relative",
    fontFamily: "var(--font-body)", color: "var(--ink)",
  },
  modalClose: {
    position: "absolute", top: 14, right: 14, background: "transparent",
    border: "none", color: "var(--ink-soft)", cursor: "pointer", padding: 4,
  },
  modalTitle: { fontFamily: "var(--font-display)", fontWeight: 700, fontSize: 17, paddingRight: 24 },
  modalSub: { fontSize: 12, color: "var(--ink-soft)", marginTop: 3 },
  actionRow: { display: "flex", gap: 8, marginTop: 14 },
  smallActionBtn: {
    display: "flex", alignItems: "center", gap: 4, flex: 1, justifyContent: "center",
    fontSize: 12.5, padding: "8px 0", borderRadius: 8,
    border: "1px solid var(--line)", background: "#fff", color: "var(--ink)",
    cursor: "pointer", fontFamily: "var(--font-body)", fontWeight: 500,
  },
  smallActionBtnDanger: {
    display: "flex", alignItems: "center", gap: 4, flex: 1, justifyContent: "center",
    fontSize: 12.5, padding: "8px 0", borderRadius: 8,
    border: "1px solid #E3C7C0", background: "#fff", color: "var(--rust)",
    cursor: "pointer", fontFamily: "var(--font-body)", fontWeight: 500,
  },
  absSummary: {
    display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap",
    fontSize: 12.5, color: "var(--ink-soft)", padding: "6px 2px 8px",
    borderBottom: "1px solid var(--line)",
  },
  absRow: {
    display: "flex", alignItems: "center", gap: 10,
    padding: "11px 4px", borderBottom: "1px solid var(--line)", cursor: "pointer",
  },
  absDetail: { fontSize: 11.5, color: "var(--ink-soft)", marginTop: 2 },
  absDeduct: {
    fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 700, color: "var(--rust)",
    flexShrink: 0, whiteSpace: "nowrap",
  },
  absDeductZero: { fontSize: 12, color: "var(--ink-soft)", flexShrink: 0, whiteSpace: "nowrap" },
  absBox: {
    marginTop: 12, padding: "10px 12px", borderRadius: 8,
    background: "#F3E4E1", color: "#7A3529", fontSize: 12.5, lineHeight: 1.55,
  },
  monthBox: {
    marginTop: 12, padding: "10px 12px", borderRadius: 8,
    background: "#F4F7F5", border: "1px solid var(--line)", fontSize: 12.5, lineHeight: 1.55,
  },
  monthRow: {
    display: "flex", alignItems: "center", gap: 8, padding: "6px 0",
    borderTop: "1px solid var(--line)",
  },
  monthRange: { marginLeft: 8, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-soft)" },
  monthFull: {
    fontSize: 11.5, padding: "4px 10px", borderRadius: 12, cursor: "pointer",
    border: "1px solid #BFD8CF", background: "#E6F1EC", color: "#2F6F62", fontFamily: "var(--font-body)", fontWeight: 600,
  },
  monthMissed: {
    fontSize: 11.5, padding: "4px 10px", borderRadius: 12, cursor: "pointer",
    border: "1px solid #E3C7C0", background: "#F3E4E1", color: "#7A3529", fontFamily: "var(--font-body)", fontWeight: 600,
  },
  settleHead: { marginTop: 12, marginBottom: 2, fontWeight: 600, fontSize: 12.5 },
  settleLine: {
    display: "flex", justifyContent: "space-between", gap: 8,
    padding: "3px 0", fontSize: 12.5, borderTop: "1px solid var(--line)",
  },
  settleSum: {
    display: "flex", justifyContent: "space-between", gap: 8,
    padding: "4px 0", fontSize: 12.5, fontWeight: 700, borderTop: "1px solid var(--ink-soft)",
  },
  settleNote: { marginTop: 10, fontSize: 11, color: "var(--ink-soft)", lineHeight: 1.55 },
  typeTag: {
    marginLeft: 6, fontSize: 10.5, padding: "1px 6px", borderRadius: 10, fontWeight: 600,
    background: "#E3ECF7", color: "#2C5C86", fontFamily: "var(--font-body)",
  },
  attBox: {
    marginTop: 12, padding: "10px 12px", borderRadius: 8,
    background: "#E7EFEA", color: "#2B4A41", fontSize: 12.5, lineHeight: 1.55,
  },
  lowAttTag: {
    fontSize: 10, background: "#F3E4E1", color: "#7A3529",
    padding: "1px 6px", borderRadius: 10, fontWeight: 600,
  },
  confirmBar: {
    marginTop: 10, padding: "10px 12px", borderRadius: 8,
    background: "#F3E4E1", color: "#7A3529", fontSize: 12.5, lineHeight: 1.5,
  },
  btnGhostSmall: {
    flex: 1, padding: "7px 0", borderRadius: 6, border: "1px solid var(--line)",
    background: "#fff", color: "var(--ink-soft)", fontFamily: "var(--font-body)",
    fontSize: 12.5, cursor: "pointer",
  },
  btnDangerSmall: {
    flex: 1, padding: "7px 0", borderRadius: 6, border: "none",
    background: "var(--rust)", color: "#fff", fontFamily: "var(--font-body)",
    fontSize: 12.5, fontWeight: 600, cursor: "pointer",
  },
  detailStatRow: {
    display: "flex", marginTop: 16, paddingTop: 12,
    borderTop: "1px solid var(--line)",
  },
  basisLine: { textAlign: "center", fontSize: 11, color: "var(--ink-soft)", marginTop: 6 },
  logRow: {
    display: "flex", alignItems: "center", gap: 8,
    padding: "9px 0", borderBottom: "1px solid var(--line)",
  },
  logDate: { fontFamily: "var(--font-mono)", fontSize: 12.5 },
  logBal: { fontSize: 11, color: "var(--jade)", marginTop: 1, fontWeight: 600 },
  logBalOver: { fontSize: 11, color: "var(--rust)", marginTop: 1, fontWeight: 600 },
  logNote: { fontSize: 11, color: "var(--ink-soft)", marginTop: 1 },
  logDays: { fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 600, color: "var(--rust)" },
  iconBtnGhost: {
    background: "transparent", border: "none", color: "var(--ink-soft)",
    cursor: "pointer", padding: 4, flexShrink: 0,
  },
  input: {
    width: "100%", boxSizing: "border-box", padding: "9px 10px",
    border: "1px solid var(--line)", borderRadius: 6, fontSize: 13.5,
    fontFamily: "var(--font-body)", color: "var(--ink)", background: "#FBFAF7",
  },
  formActions: { display: "flex", gap: 8, marginTop: 14 },
  btnGhost: {
    flex: 1, padding: "10px 0", borderRadius: 8, border: "1px solid var(--line)",
    background: "#fff", color: "var(--ink-soft)", fontFamily: "var(--font-body)",
    fontSize: 13.5, cursor: "pointer",
  },
  btnPrimary: {
    flex: 1, padding: "10px 0", borderRadius: 8, border: "none",
    background: "var(--jade)", color: "#fff", fontFamily: "var(--font-body)",
    fontSize: 13.5, fontWeight: 600, cursor: "pointer",
  },
};
