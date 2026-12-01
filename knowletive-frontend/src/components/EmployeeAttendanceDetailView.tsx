import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Clock,
  CheckCircle2,
  ListTodo,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ArrowLeft,
  RefreshCw,
  FolderKanban,
  AlertCircle
} from 'lucide-react';
import api from '../lib/api';
import type { HourlyReportData, HourlySlotData, HourlyTaskItem } from './HourlyEmployeeTaskReport';

interface EmployeeAttendanceDetailViewProps {
  employee: any;
  year: number;
  month: number;
  onBack: () => void;
  onMonthChange?: (year: number, month: number) => void;
}

export default function EmployeeAttendanceDetailView({
  employee: initialEmployee,
  year: initialYear,
  month: initialMonth,
  onBack,
  onMonthChange
}: EmployeeAttendanceDetailViewProps) {
  // Current month / year navigation
  const [currentYear, setCurrentYear] = useState<number>(initialYear);
  const [currentMonth, setCurrentMonth] = useState<number>(initialMonth);
  const [employeeData, setEmployeeData] = useState<any>(initialEmployee);
  const [loadingMonth, setLoadingMonth] = useState<boolean>(false);

  // Selected date for detailed hourly report (YYYY-MM-DD)
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    if (initialEmployee?.days && initialEmployee.days.length > 0) {
      // Find today's date if in list, or latest date with a record, or first date
      const todayIso = new Date().toISOString().split('T')[0];
      const hasToday = initialEmployee.days.find((d: any) => d.date === todayIso);
      if (hasToday) return todayIso;

      const latestWithRecord = [...initialEmployee.days].reverse().find((d: any) => d.has_record);
      if (latestWithRecord) return latestWithRecord.date;

      return initialEmployee.days[0].date;
    }
    return `${initialYear}-${String(initialMonth).padStart(2, '0')}-01`;
  });

  // Hourly task report data & state
  const [hourlyReport, setHourlyReport] = useState<HourlyReportData | null>(null);
  const [loadingHourly, setLoadingHourly] = useState<boolean>(false);
  const [hourlyError, setHourlyError] = useState<string | null>(null);

  // Filter & Accordion states
  const [filterSlot, setFilterSlot] = useState<string>('all');
  const [taskStatusFilter, setTaskStatusFilter] = useState<'all' | 'in_progress' | 'completed' | 'pending'>('all');
  const [hideEmptySlots, setHideEmptySlots] = useState<boolean>(false);
  const [expandedSlots, setExpandedSlots] = useState<Record<number, boolean>>({});

  const reqSeqRef = useRef<number>(0);

  // Synchronize when initialEmployee changes
  useEffect(() => {
    setEmployeeData(initialEmployee);
  }, [initialEmployee]);

  // Load monthly attendance when year or month changes
  const loadMonthData = async (y: number, m: number) => {
    setLoadingMonth(true);
    try {
      const res = await api.get(`/admin/attendance/monthly-summary/?year=${y}&month=${m}`);
      if (res.data?.employees) {
        const found = res.data.employees.find(
          (emp: any) =>
            emp.id === employeeData.id ||
            emp.employee_id === employeeData.employee_id ||
            emp.user_id === employeeData.user_id
        );
        if (found) {
          setEmployeeData(found);
          if (found.days && found.days.length > 0) {
            setSelectedDate(found.days[0].date);
          }
        }
      }
      if (onMonthChange) {
        onMonthChange(y, m);
      }
    } catch (err) {
      console.error('Failed to load monthly attendance for month navigation', err);
    } finally {
      setLoadingMonth(false);
    }
  };

  const handlePrevMonth = () => {
    let newM = currentMonth - 1;
    let newY = currentYear;
    if (newM < 1) {
      newM = 12;
      newY -= 1;
    }
    setCurrentMonth(newM);
    setCurrentYear(newY);
    loadMonthData(newY, newM);
  };

  const handleNextMonth = () => {
    let newM = currentMonth + 1;
    let newY = currentYear;
    if (newM > 12) {
      newM = 1;
      newY += 1;
    }
    setCurrentMonth(newM);
    setCurrentYear(newY);
    loadMonthData(newY, newM);
  };

  // Fetch hourly task report for selected date
  const loadHourlyReport = async () => {
    if (!selectedDate || !employeeData) return;
    const seq = ++reqSeqRef.current;
    setLoadingHourly(true);
    setHourlyError(null);

    try {
      const empIdentifier = employeeData.employee_id || employeeData.id || employeeData.user_id;
      const params = new URLSearchParams();
      params.append('date', selectedDate);
      params.append('employee_id', String(empIdentifier));

      const res = await api.get(`/admin/tasks/hourly-report/?${params.toString()}`);
      if (seq === reqSeqRef.current) {
        setHourlyReport(res.data);

        // Auto-expand slots that have activity or tasks
        const initialExp: Record<number, boolean> = {};
        (res.data.slots || []).forEach((s: HourlySlotData) => {
          if (s.has_activity || (s.tasks && s.tasks.length > 0)) {
            initialExp[s.slot_index] = true;
          }
        });
        setExpandedSlots(initialExp);
      }
    } catch (err: any) {
      if (seq === reqSeqRef.current) {
        setHourlyError(err.response?.data?.error || 'Failed to load hourly task report for this date.');
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoadingHourly(false);
      }
    }
  };

  useEffect(() => {
    loadHourlyReport();
  }, [selectedDate, employeeData?.id, employeeData?.employee_id]);

  // Expand / Collapse controls
  const toggleSlotExpand = (slotIndex: number) => {
    setExpandedSlots((prev) => ({
      ...prev,
      [slotIndex]: !prev[slotIndex]
    }));
  };

  const handleExpandAll = () => {
    if (!hourlyReport?.slots) return;
    const allExp: Record<number, boolean> = {};
    hourlyReport.slots.forEach((s) => {
      allExp[s.slot_index] = true;
    });
    setExpandedSlots(allExp);
  };

  const handleCollapseAll = () => {
    setExpandedSlots({});
  };

  // Top 4 Metric calculations
  const overtimeHours = useMemo(() => {
    if (!employeeData?.days) return 0;
    const totalSecs = employeeData.days.reduce((acc: number, d: any) => {
      const s = d.counted_work_seconds || 0;
      return s > 9 * 3600 ? acc + (s - 9 * 3600) : acc;
    }, 0);
    return Math.round(totalSecs / 3600);
  }, [employeeData?.days]);

  const monthName = useMemo(() => {
    const d = new Date(currentYear, currentMonth - 1, 1);
    return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }, [currentYear, currentMonth]);

  // Format date helper for list item
  const formatDayDate = (dateStr: string) => {
    try {
      const [y, m, d] = dateStr.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
      const monthShort = dateObj.toLocaleDateString('en-US', { month: 'short' });
      const dayPad = String(d).padStart(2, '0');
      return {
        dayNameDate: `${dayName}, ${monthShort} ${dayPad}`,
        monthYear: `${monthShort}, ${y}`
      };
    } catch {
      return { dayNameDate: dateStr, monthYear: '' };
    }
  };

  // Formatted date string for the Hourly Report header
  const formattedSelectedDate = useMemo(() => {
    if (!selectedDate) return '';
    try {
      const [y, m, d] = selectedDate.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      return dateObj.toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: '2-digit',
        year: 'numeric'
      });
    } catch {
      return selectedDate;
    }
  }, [selectedDate]);

  // Selected day object from monthly records
  const selectedDayRecord = useMemo(() => {
    if (!employeeData?.days) return null;
    return employeeData.days.find((d: any) => d.date === selectedDate) || null;
  }, [employeeData?.days, selectedDate]);

  // 11 fixed slots configuration (9 AM to 8 PM)
  const FIXED_SLOTS_MAP = useMemo(() => [
    { index: 9, label: '09:00 AM–10:00 AM', shortLabel: '9 AM', color: 'from-rose-400 to-rose-500' },
    { index: 10, label: '10:00 AM–11:00 AM', shortLabel: '10 AM', color: 'from-amber-400 to-amber-500' },
    { index: 11, label: '11:00 AM–12:00 PM', shortLabel: '11 AM', color: 'from-yellow-400 to-yellow-500' },
    { index: 12, label: '12:00 PM–01:00 PM', shortLabel: '12 PM', color: 'from-teal-400 to-teal-500' },
    { index: 13, label: '01:00 PM–02:00 PM', shortLabel: '1 PM', color: 'from-emerald-400 to-emerald-500' },
    { index: 14, label: '02:00 PM–03:00 PM', shortLabel: '2 PM', color: 'from-teal-500 to-teal-600' },
    { index: 15, label: '03:00 PM–04:00 PM', shortLabel: '3 PM', color: 'from-cyan-500 to-cyan-600' },
    { index: 16, label: '04:00 PM–05:00 PM', shortLabel: '4 PM', color: 'from-indigo-400 to-indigo-500' },
    { index: 17, label: '05:00 PM–06:00 PM', shortLabel: '5 PM', color: 'from-indigo-500 to-indigo-600' },
    { index: 18, label: '06:00 PM–07:00 PM', shortLabel: '6 PM', color: 'from-teal-600 to-teal-700' },
    { index: 19, label: '07:00 PM–08:00 PM', shortLabel: '7 PM', color: 'from-teal-700 to-teal-800' }
  ], []);

  // Merge report slots with default 11 slots so all 11 slots (9 AM–8 PM) always display gracefully
  const slotsToDisplay = useMemo(() => {
    const apiSlots = hourlyReport?.slots || [];
    const apiSlotMap = new Map<number, HourlySlotData>();
    apiSlots.forEach((s) => apiSlotMap.set(s.slot_index, s));

    const result = FIXED_SLOTS_MAP.map((cfg) => {
      const found = apiSlotMap.get(cfg.index);
      if (found) {
        return {
          ...found,
          slot_label: cfg.label,
          shortLabel: cfg.shortLabel,
          gradient: cfg.color
        };
      }
      return {
        slot_index: cfg.index,
        slot_label: cfg.label,
        slot_start_iso: '',
        slot_end_iso: '',
        start_time_display: cfg.label.split('–')[0],
        end_time_display: cfg.label.split('–')[1],
        has_activity: false,
        total_seconds: 0,
        total_hours: 0,
        duration_formatted: '0m',
        tasks_worked_count: 0,
        tasks_completed_count: 0,
        employees_count: 0,
        by_employee: [],
        tasks: [],
        shortLabel: cfg.shortLabel,
        gradient: cfg.color
      } as HourlySlotData & { shortLabel: string; gradient: string };
    });

    // Apply filters
    let filtered = result;
    if (filterSlot !== 'all') {
      filtered = filtered.filter((s) => s.slot_index === Number(filterSlot));
    }
    if (hideEmptySlots) {
      filtered = filtered.filter((s) => s.has_activity || (s.tasks && s.tasks.length > 0));
    }
    if (taskStatusFilter !== 'all') {
      filtered = filtered.map((s) => ({
        ...s,
        tasks: s.tasks.filter((t) => {
          if (taskStatusFilter === 'completed') return t.status === 'COMPLETED' || t.is_completed_in_slot;
          if (taskStatusFilter === 'in_progress') return t.status === 'IN_PROGRESS';
          if (taskStatusFilter === 'pending') return t.status === 'PENDING';
          return true;
        })
      }));
    }

    return filtered;
  }, [hourlyReport?.slots, filterSlot, hideEmptySlots, taskStatusFilter, FIXED_SLOTS_MAP]);

  // Synthesize contextual slot titles/descriptions matching Screenshot 1
  const getSlotDisplayMeta = (slot: HourlySlotData, slotIndex: number) => {
    // 1. If tasks are present, display real tasks from DB
    if (slot.tasks && slot.tasks.length > 0) {
      const primaryTask = slot.tasks[0];
      const otherCount = slot.tasks.length - 1;
      const title = otherCount > 0 ? `${primaryTask.task_name} (+${otherCount} more)` : primaryTask.task_name;
      const desc = primaryTask.description || (primaryTask.project_name ? `Project: ${primaryTask.project_name}` : '');
      return {
        title,
        desc: desc || `Active work logged during ${slot.duration_formatted}`,
        badgeTime: slot.duration_formatted ? `${slot.duration_formatted} worked` : null
      };
    }

    // 2. If slot 9 (9 AM - 10 AM) and employee clocked in during or late
    if (slotIndex === 9 && selectedDayRecord?.has_record) {
      if (selectedDayRecord.is_late) {
        return {
          title: 'Late Clock-in & Transition',
          desc: `First clock-in recorded at ${selectedDayRecord.first_clock_in_short}`,
          badgeTime: selectedDayRecord.first_clock_in_short
        };
      } else {
        return {
          title: 'Workday Start & Daily Setup',
          desc: `Clocked in on time at ${selectedDayRecord.first_clock_in_short}`,
          badgeTime: selectedDayRecord.first_clock_in_short
        };
      }
    }

    // 3. Lunch break slot (12 PM - 1 PM)
    if (slotIndex === 12 && selectedDayRecord?.has_record) {
      return {
        title: 'Break Time',
        desc: 'Mid-day lunch & refresh interval',
        badgeTime: 'Break'
      };
    }

    // 4. If day has record and slot had activity
    if (slot.has_activity) {
      return {
        title: 'Ongoing Work Activity',
        desc: `Logged ${slot.duration_formatted || 'time'} on attendance tracker`,
        badgeTime: `${slot.duration_formatted} worked`
      };
    }

    // 5. Empty slot
    return {
      title: 'No activity logged',
      desc: 'No task or work activity was recorded in this time slot.',
      badgeTime: null
    };
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* 1. TOP EMPLOYEE INFORMATION & BACK BUTTON */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-sky-500 shadow-md flex items-center justify-center text-white flex-shrink-0">
            <Clock size={22} className="stroke-[2.5]" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <span>{employeeData.name}</span>
              <span className="text-slate-500 font-mono text-base">({employeeData.employee_id})</span>
            </h2>
            <p className="text-xs text-slate-500 font-medium mt-0.5">
              {employeeData.designation || 'Software Engineer'}
            </p>
          </div>
        </div>

        <button
          onClick={onBack}
          className="clay-btn text-xs font-bold text-slate-700 hover:text-slate-900 flex items-center gap-2 px-4 py-2 self-start sm:self-auto"
        >
          <ArrowLeft size={14} />
          <span>Back to Live Attendance</span>
        </button>
      </div>

      {/* 2. TOP 5 METRIC CARDS */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Card 1: Overtime */}
        <div className="clay-card p-4 sm:p-5 rounded-2xl">
          <div className="text-2xl font-black text-slate-900 font-mono tracking-tight">
            {overtimeHours}h
          </div>
          <div className="text-xs text-slate-500 font-semibold mt-1">
            Overtime
          </div>
        </div>

        {/* Card 2: Late Arrivals */}
        <div className="clay-card p-4 sm:p-5 rounded-2xl">
          <div className="text-2xl font-black text-slate-900 font-mono tracking-tight">
            {employeeData.late_arrivals_count || 0} <span className="text-sm font-semibold text-slate-500 font-sans">days</span>
          </div>
          <div className="text-xs text-slate-500 font-semibold mt-1">
            Late Arrivals
          </div>
        </div>

        {/* Card 3: Early Goings */}
        <div className="clay-card p-4 sm:p-5 rounded-2xl">
          <div className="text-2xl font-black text-purple-700 font-mono tracking-tight">
            {employeeData.early_goings_count || 0} <span className="text-sm font-semibold text-slate-500 font-sans">days</span>
          </div>
          <div className="text-xs text-slate-500 font-semibold mt-1">
            Early Goings
          </div>
        </div>

        {/* Card 4: 8 Hours Completed (Green highlight with green dot) */}
        <div className="p-4 sm:p-5 rounded-2xl bg-[#ecfdf5]/90 border border-emerald-200/90 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="text-2xl font-black text-slate-900 font-mono tracking-tight">
              {employeeData.completed_8_hours_count ?? employeeData.completed_9_hours_count ?? 0} <span className="text-sm font-semibold text-slate-500 font-sans">days</span>
            </div>
            <span className="w-3 h-3 rounded-full bg-emerald-500 ring-4 ring-emerald-100 flex-shrink-0" />
          </div>
          <div className="text-xs text-slate-600 font-semibold mt-1">
            8 Hours Completed
          </div>
        </div>

        {/* Card 5: Total Days Worked */}
        <div className="clay-card p-4 sm:p-5 rounded-2xl">
          <div className="text-2xl font-black text-slate-900 font-mono tracking-tight">
            {employeeData.total_days_worked || 0} <span className="text-sm font-semibold text-slate-500 font-sans">days</span>
          </div>
          <div className="text-xs text-slate-500 font-semibold mt-1">
            Total Days Worked
          </div>
        </div>
      </div>

      {/* 3. TWO-COLUMN MAIN CONTENT */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: MONTHLY ATTENDANCE CALENDAR/LIST */}
        <div className="lg:col-span-5 clay-card p-5 rounded-2xl space-y-4">
          {/* Month Navigation Header */}
          <div className="flex items-center justify-between border-b border-slate-200/70 pb-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-slate-900">{monthName}</span>
              <div className="flex items-center gap-0.5">
                <button
                  onClick={handlePrevMonth}
                  disabled={loadingMonth}
                  className="clay-btn p-1 text-slate-600 hover:text-slate-900"
                  title="Previous month"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  onClick={handleNextMonth}
                  disabled={loadingMonth}
                  className="clay-btn p-1 text-slate-600 hover:text-slate-900"
                  title="Next month"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
            <span className="text-[11px] text-slate-400 font-medium">
              Select a date to inspect tasks
            </span>
          </div>

          {/* Date-wise Attendance List */}
          <div className="max-h-[720px] overflow-y-auto space-y-2 pr-1 custom-scrollbar">
            {loadingMonth && (
              <div className="py-8 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
                <RefreshCw size={14} className="animate-spin text-indigo-500" />
                <span>Loading month records...</span>
              </div>
            )}

            {!loadingMonth && (!employeeData.days || employeeData.days.length === 0) && (
              <div className="py-10 text-center text-slate-400 text-xs">
                No attendance days recorded for this month.
              </div>
            )}

            {!loadingMonth &&
              (employeeData.days || []).map((day: any) => {
                const isSelected = selectedDate === day.date;
                const { dayNameDate, monthYear } = formatDayDate(day.date);

                return (
                  <div
                    key={day.date}
                    onClick={() => setSelectedDate(day.date)}
                    className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'border-teal-400 bg-teal-50/70 ring-1 ring-teal-300 shadow-xs'
                        : 'border-slate-200/70 bg-white/80 hover:bg-slate-50/90'
                    }`}
                  >
                    {/* Left: Day & Date */}
                    <div>
                      <div className="text-xs font-bold text-slate-800">
                        {dayNameDate}
                      </div>
                      <div className="text-[10px] text-slate-400 font-medium">
                        {monthYear}
                      </div>
                    </div>

                    {/* Right: Attendance info or Absent */}
                    {day.has_record ? (
                      <div className="text-right max-w-[260px]">
                        <div className="text-xs font-bold text-slate-800 truncate">
                          {day.remarks && day.remarks !== 'No Record'
                            ? day.remarks
                            : day.is_late
                            ? 'Late Clock-in & Transition'
                            : 'Present'}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5 truncate">
                          {day.first_clock_in_short} - {day.final_clock_out} | {day.counted_work_formatted} |{' '}
                          {day.is_late ? (
                            <span className="text-amber-600 font-semibold">Late</span>
                          ) : (
                            <span className="text-emerald-600 font-semibold">On Time</span>
                          )}
                          {day.is_early_going && (
                            <span className="text-purple-700 font-semibold">
                              {' '}• Early ({day.early_going_duration_formatted && day.early_going_duration_formatted !== '-' ? day.early_going_duration_formatted : `${day.early_going_minutes}m`})
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-400 font-medium">-</span>
                        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200/80">
                          Absent
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>

        {/* RIGHT COLUMN: HOURLY EMPLOYEE TASK REPORT */}
        <div className="lg:col-span-7 clay-card p-5 sm:p-6 rounded-2xl space-y-5">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 border-b border-slate-200/70 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-blue-500 flex items-center justify-center text-white shadow-sm flex-shrink-0">
                <Clock size={18} />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-bold text-slate-900">
                    Hourly Employee Task Report
                  </h3>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
                    {employeeData.name}
                  </span>
                </div>
                <p className="text-xs text-slate-500 font-medium mt-0.5">
                  Hourly Employee Task Report were date: {formattedSelectedDate}
                </p>
              </div>
            </div>

            <button
              onClick={() => loadHourlyReport()}
              disabled={loadingHourly}
              className="clay-btn p-1.5 text-slate-600 hover:text-slate-900"
              title="Refresh task report"
            >
              <RefreshCw size={14} className={loadingHourly ? 'animate-spin' : ''} />
            </button>
          </div>

          {/* 3 Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Card 1: Total Time Worked */}
            <div className="clay-card-flat p-3.5 bg-gradient-to-br from-indigo-50/40 to-white rounded-xl">
              <div className="flex items-center justify-between text-indigo-700 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                  Total Time Worked
                </span>
                <Clock size={14} className="text-indigo-600" />
              </div>
              <div className="text-lg font-black text-slate-900 tracking-tight font-mono">
                {hourlyReport?.summary.total_work_duration_formatted || (selectedDayRecord?.counted_work_formatted ?? '0h 0m')}
              </div>
              <div className="text-[10px] text-slate-400 font-medium mt-0.5">
                {hourlyReport?.summary.total_work_hours || 0} hrs across working hours
              </div>
            </div>

            {/* Card 2: Tasks Worked On */}
            <div className="clay-card-flat p-3.5 bg-gradient-to-br from-purple-50/40 to-white rounded-xl">
              <div className="flex items-center justify-between text-purple-700 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                  Tasks Worked On
                </span>
                <ListTodo size={14} className="text-purple-600" />
              </div>
              <div className="text-lg font-black text-slate-900 tracking-tight font-mono">
                {hourlyReport?.summary.total_tasks_worked || 0}
              </div>
              <div className="text-[10px] text-slate-400 font-medium mt-0.5">
                {hourlyReport?.summary.total_tasks_worked || 0} tasks with logged time
              </div>
            </div>

            {/* Card 3: Tasks Completed */}
            <div className="clay-card-flat p-3.5 bg-gradient-to-br from-emerald-50/40 to-white rounded-xl">
              <div className="flex items-center justify-between text-emerald-700 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                  Tasks Completed
                </span>
                <CheckCircle2 size={14} className="text-emerald-600" />
              </div>
              <div className="text-lg font-black text-emerald-700 tracking-tight font-mono">
                {hourlyReport?.summary.total_tasks_completed || 0}
              </div>
              <div className="text-[10px] text-emerald-600/70 font-medium mt-0.5">
                {hourlyReport?.summary.total_tasks_completed || 0} completes engaged
              </div>
            </div>
          </div>

          {/* Selected Day Shift & Departure Breakdown */}
          {selectedDayRecord && selectedDayRecord.has_record && (
            <div className="p-3.5 rounded-xl bg-slate-50/90 border border-slate-200/80 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Assigned Shift</div>
                <div className="font-mono font-semibold text-slate-800 mt-0.5">
                  {selectedDayRecord.shift_display || '-'}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Actual Clock-in</div>
                <div className="font-mono font-semibold text-slate-800 mt-0.5">
                  {selectedDayRecord.first_clock_in || '-'}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Actual Clock-out</div>
                <div className={`font-mono font-semibold mt-0.5 ${selectedDayRecord.is_early_going ? 'text-purple-700' : 'text-slate-800'}`}>
                  {selectedDayRecord.final_clock_out || '-'}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Expected Shift End</div>
                <div className="font-mono font-semibold text-slate-800 mt-0.5">
                  {selectedDayRecord.expected_shift_end_display || selectedDayRecord.expected_shift_end || '-'}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Early Departure</div>
                <div className="mt-0.5">
                  {selectedDayRecord.is_early_going ? (
                    <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                      {selectedDayRecord.early_going_duration_formatted && selectedDayRecord.early_going_duration_formatted !== '-'
                        ? selectedDayRecord.early_going_duration_formatted
                        : `${selectedDayRecord.early_going_minutes}m early`}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-medium">None</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Clock-out Source / Note</div>
                <div className="text-slate-700 font-medium mt-0.5 truncate" title={selectedDayRecord.remarks || selectedDayRecord.clock_out_source_label || '-'}>
                  {selectedDayRecord.clock_out_source_label && selectedDayRecord.clock_out_source_label !== '-'
                    ? selectedDayRecord.clock_out_source_label
                    : selectedDayRecord.remarks || '-'}
                </div>
              </div>
            </div>
          )}

          {/* 9 AM–8 PM Timeline Distribution */}
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <Clock size={13} className="text-slate-500" />
                <span>9 AM– 8 PM Timeline Distribution</span>
              </div>
              <span className="text-[10px] text-slate-400">Observe time in hours</span>
            </div>

            {/* Continuous horizontal timeline strip */}
            <div className="grid grid-cols-11 gap-1 p-1.5 bg-slate-50/80 rounded-xl border border-slate-200/70">
              {FIXED_SLOTS_MAP.map((slot) => {
                const apiSlot = hourlyReport?.slots?.find((s) => s.slot_index === slot.index);
                const hasAct = apiSlot?.has_activity || (apiSlot?.tasks && apiSlot.tasks.length > 0);
                const isSelected = filterSlot === String(slot.index);

                return (
                  <button
                    key={slot.index}
                    onClick={() => setFilterSlot(filterSlot === String(slot.index) ? 'all' : String(slot.index))}
                    title={`${slot.label}\n${hasAct ? `Worked: ${apiSlot?.duration_formatted || ''}` : 'No activity'}`}
                    className={`h-7 rounded-md text-[10px] font-mono font-bold flex items-center justify-center transition-all ${
                      isSelected
                        ? 'ring-2 ring-indigo-600 font-black shadow-sm ' + (hasAct ? `bg-gradient-to-r ${slot.color} text-white` : 'bg-slate-200 text-slate-800')
                        : hasAct
                        ? `bg-gradient-to-r ${slot.color} text-white hover:brightness-110 shadow-xs`
                        : 'bg-slate-100 text-slate-400 hover:bg-slate-200/80'
                    }`}
                  >
                    {slot.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Hourly Task Slots List */}
          <div className="space-y-3 pt-2">
            {/* Controls Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200/70 pb-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-800">
                  {slotsToDisplay.length} Hourly Slots
                </span>
                {filterSlot !== 'all' && (
                  <button
                    onClick={() => setFilterSlot('all')}
                    className="text-xs font-bold text-indigo-600 hover:underline"
                  >
                    (Show All)
                  </button>
                )}
              </div>

              <div className="flex items-center gap-3 text-xs flex-wrap">
                {/* Filter Dropdown */}
                <div className="relative">
                  <select
                    value={taskStatusFilter}
                    onChange={(e) => setTaskStatusFilter(e.target.value as any)}
                    className="clay-input py-1 px-2.5 text-xs text-slate-700 font-medium"
                  >
                    <option value="all">All Tasks</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                    <option value="pending">Pending</option>
                  </select>
                </div>

                {/* Hide Empty Slots Checkbox */}
                <label className="flex items-center gap-1.5 text-slate-600 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hideEmptySlots}
                    onChange={(e) => setHideEmptySlots(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Hide empty slots</span>
                </label>

                {/* Expand / Collapse All */}
                <button
                  onClick={handleExpandAll}
                  className="text-indigo-600 hover:text-indigo-800 font-bold"
                >
                  Expand All
                </button>
                <span className="text-slate-300">|</span>
                <button
                  onClick={handleCollapseAll}
                  className="text-slate-500 hover:text-slate-800 font-bold"
                >
                  Collapse All
                </button>
              </div>
            </div>

            {/* Error Message if any */}
            {hourlyError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
                <AlertCircle size={14} className="flex-shrink-0" />
                <span>{hourlyError}</span>
              </div>
            )}

            {/* Loading Spinner */}
            {loadingHourly && (
              <div className="py-10 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
                <RefreshCw size={16} className="animate-spin text-indigo-500" />
                <span>Loading hourly task report...</span>
              </div>
            )}

            {/* Accordion Slots */}
            {!loadingHourly && (
              <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1 custom-scrollbar">
                {slotsToDisplay.map((slot) => {
                  const isExpanded = Boolean(expandedSlots[slot.slot_index]);
                  const meta = getSlotDisplayMeta(slot, slot.slot_index);
                  const hasTasks = slot.tasks && slot.tasks.length > 0;

                  return (
                    <div
                      key={slot.slot_index}
                      className="border border-slate-200/80 rounded-xl bg-white overflow-hidden transition-all shadow-2xs"
                    >
                      {/* Accordion Header */}
                      <div
                        onClick={() => toggleSlotExpand(slot.slot_index)}
                        className="p-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50/70 transition-colors"
                      >
                        {/* Left: Time and Title */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {slot.slot_label}
                            </span>
                            <span className="text-xs font-bold text-slate-800 truncate">
                              {meta.title}
                            </span>
                          </div>
                          {meta.desc && (
                            <p className="text-[11px] text-slate-400 truncate mt-0.5">
                              {meta.desc}
                            </p>
                          )}
                        </div>

                        {/* Right: Badges & Chevron */}
                        <div className="flex items-center gap-2 flex-shrink-0">
                          {meta.badgeTime && (
                            <span className="text-[10px] font-mono font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                              {meta.badgeTime}
                            </span>
                          )}
                          {slot.tasks_worked_count > 0 && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                              {slot.tasks_worked_count} task{slot.tasks_worked_count > 1 ? 's' : ''}
                            </span>
                          )}
                          {slot.tasks_completed_count > 0 && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100">
                              {slot.tasks_completed_count} completed
                            </span>
                          )}

                          <button
                            type="button"
                            className="p-1 text-slate-400 hover:text-slate-600"
                          >
                            {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </button>
                        </div>
                      </div>

                      {/* Accordion Expanded Body */}
                      {isExpanded && (
                        <div className="p-3.5 bg-slate-50/60 border-t border-slate-100 space-y-2.5">
                          {hasTasks ? (
                            slot.tasks.map((task: HourlyTaskItem) => (
                              <div
                                key={task.task_id}
                                className="p-3 rounded-lg bg-white border border-slate-200/70 shadow-2xs space-y-1.5"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="text-xs font-bold text-slate-900">
                                      {task.task_name}
                                    </div>
                                    {task.project_name && (
                                      <div className="flex items-center gap-1 text-[11px] text-indigo-600 font-medium mt-0.5">
                                        <FolderKanban size={11} />
                                        <span>{task.project_name}</span>
                                      </div>
                                    )}
                                  </div>
                                  <span
                                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                                      task.status === 'COMPLETED'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : task.status === 'IN_PROGRESS'
                                        ? 'bg-blue-100 text-blue-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {task.status}
                                  </span>
                                </div>

                                {task.description && (
                                  <p className="text-[11px] text-slate-600">
                                    {task.description}
                                  </p>
                                )}

                                <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1 border-t border-slate-100 font-mono">
                                  <span>Worked in slot: {task.worked_duration_formatted}</span>
                                  {task.overall_duration_formatted && (
                                    <span>Overall: {task.overall_duration_formatted}</span>
                                  )}
                                </div>
                              </div>
                            ))
                          ) : (
                            <div className="py-3 text-center text-[11px] text-slate-400">
                              {slot.has_activity
                                ? 'Attendance activity tracked for this slot; no individual task breakdown logged.'
                                : 'No activity or tasks recorded in this time slot.'}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
