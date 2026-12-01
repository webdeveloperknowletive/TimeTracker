import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users, Clock, CheckCircle2, AlertTriangle, Download,
  RefreshCw, Eye, X, UserX, Clock4
} from 'lucide-react';
import {
  ResponsiveContainer, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, LabelList
} from 'recharts';
import api from '../lib/api';

interface DateRange {
  start_date: string;
  end_date: string;
  start_date_display: string;
  end_date_display: string;
  is_single_day: boolean;
}

interface SummaryData {
  working_now_count: number;
  total_employees: number;
  working_now_text: string;
  total_work_seconds: number;
  total_work_formatted: string;
  completed_tasks_count: number;
  total_tasks_count: number;
  tasks_completed_text: string;
  late_arrivals_count: number;
  absent_days_count: number;
  half_days_count: number;
}

interface DailyWorkBreakItem {
  date: string;
  day_name: string;
  label: string;
  work_hours: number;
  work_formatted: string;
  break_hours: number;
  break_formatted: string;
  total_hours: number;
}

interface TaskStatusSegment {
  name: string;
  key: string;
  value: number;
  percentage: number;
  color: string;
}

interface TaskStatusData {
  total_tasks: number;
  just_started_count: number;
  just_started_percentage: number;
  in_progress_count: number;
  in_progress_percentage: number;
  completed_count: number;
  completed_percentage: number;
  segments: TaskStatusSegment[];
}

interface WorkTimeByEmployeeItem {
  user_id: number;
  employee_id: string;
  name: string;
  short_name: string;
  work_seconds: number;
  work_hours: number;
  work_formatted: string;
}

interface TaskByHourItem {
  hour: number;
  slot_label: string;
  full_label: string;
  distinct_tasks_count: number;
  task_names: string[];
}

interface DetailedDay {
  date: string;
  date_display: string;
  day_name: string;
  status: string;
  start_time: string | null;
  start_time_display: string;
  end_time: string | null;
  end_time_display: string;
  work_seconds: number;
  work_formatted: string;
  break_seconds: number;
  break_formatted: string;
  is_late: boolean;
  is_nine_hours: boolean;
  is_eight_hours?: boolean;
  is_half_day?: boolean;
  is_absent?: boolean;
  break_segments: any[];
}

interface EmployeeTask {
  task_id: string;
  task_name: string;
  project_name: string;
  status: string;
  duration_seconds: number;
  duration_formatted: string;
  date?: string;
  start_time?: string;
  end_time?: string;
  completed_at?: string;
}

interface EmployeeActivityItem {
  user_id: number;
  employee_id: string;
  name: string;
  email: string;
  department: string;
  current_task: string;
  current_project: string;
  reported_project_status: string | null;
  reported_project_status_display: string;
  work_seconds: number;
  work_formatted: string;
  late_days_count: number;
  half_days_count: number;
  absent_days_count: number;
  nine_hour_days_count: number;
  eight_hour_days_count?: number;
  detailed_days: DetailedDay[];
  tasks: EmployeeTask[];
}

interface TeamOverviewResponse {
  period: string;
  period_label: string;
  date_range: DateRange;
  summary: SummaryData;
  daily_work_break: DailyWorkBreakItem[];
  task_status: TaskStatusData;
  work_time_by_employee: WorkTimeByEmployeeItem[];
  tasks_by_hour: TaskByHourItem[];
  employee_activity: EmployeeActivityItem[];
  filter_options: {
    employees: Array<{ id: number; employee_id: string; name: string }>;
    projects: string[];
  };
}

export default function AdminTeamOverview() {
  const [period, setPeriod] = useState<string>('monthly');
  const [specificDate, setSpecificDate] = useState<string>('');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
  const [selectedProject, setSelectedProject] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [data, setData] = useState<TeamOverviewResponse | null>(null);

  // Modal inspection for employee activity
  const [selectedEmployeeForModal, setSelectedEmployeeForModal] = useState<EmployeeActivityItem | null>(null);
  const [modalTab, setModalTab] = useState<'attendance' | 'tasks'>('attendance');

  // Chart inspection highlight
  const [highlightStatus, setHighlightStatus] = useState<string | null>(null);

  const fetchOverviewData = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg('');

      const params = new URLSearchParams();
      params.set('period', period);

      if (period === 'specific_date' && specificDate) {
        params.set('date', specificDate);
      } else if (period === 'custom') {
        if (customStartDate) params.set('start_date', customStartDate);
        if (customEndDate) params.set('end_date', customEndDate);
      }

      if (selectedEmployeeId) {
        params.set('employee_id', selectedEmployeeId);
      }
      if (selectedProject) {
        params.set('project', selectedProject);
      }

      const res = await api.get(`/admin/team-overview/?${params.toString()}`);
      setData(res.data);
    } catch (err: any) {
      console.error('Failed to load team overview:', err);
      setErrorMsg(err.response?.data?.error || 'Failed to load team overview data.');
    } finally {
      setLoading(false);
    }
  }, [period, specificDate, customStartDate, customEndDate, selectedEmployeeId, selectedProject]);

  useEffect(() => {
    fetchOverviewData();
  }, [fetchOverviewData]);

  const handleClearFilters = () => {
    setPeriod('monthly');
    setSpecificDate('');
    setCustomStartDate('');
    setCustomEndDate('');
    setSelectedEmployeeId('');
    setSelectedProject('');
    setHighlightStatus(null);
  };

  const handleExportCsv = async () => {
    try {
      const params = new URLSearchParams();
      params.set('period', period);
      if (period === 'specific_date' && specificDate) params.set('date', specificDate);
      if (period === 'custom') {
        if (customStartDate) params.set('start_date', customStartDate);
        if (customEndDate) params.set('end_date', customEndDate);
      }
      if (selectedEmployeeId) params.set('employee_id', selectedEmployeeId);
      if (selectedProject) params.set('project', selectedProject);

      const res = await api.get(`/admin/team-overview/export/?${params.toString()}`, {
        responseType: 'blob'
      });

      const blob = new Blob([res.data], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `team_overview_${data?.date_range.start_date || 'report'}.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Failed to export CSV:', err);
      alert('Failed to export CSV. Please try again.');
    }
  };

  const isFilterActive = period !== 'monthly' || !!selectedEmployeeId || !!selectedProject;

  // Filtered employee activity table (e.g. if a task status donut segment is clicked)
  const filteredEmployeeActivity = useMemo(() => {
    if (!data?.employee_activity) return [];
    if (!highlightStatus) return data.employee_activity;

    return data.employee_activity.filter(emp => {
      if (emp.reported_project_status === highlightStatus) return true;
      return emp.tasks.some(t => t.status === highlightStatus);
    });
  }, [data?.employee_activity, highlightStatus]);

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* TOP HEADER & CONTROLS */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-sm">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              Team Overview
            </h1>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200/60">
              <span className="w-1.5 h-1.5 rounded-full bg-teal-500 animate-pulse"></span>
              Live Verified (IST)
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-1">
            Time, tasks and attendance at a glance • <span className="font-semibold text-slate-700">{data?.period_label || 'Current Period'}</span>
          </p>
        </div>

        {/* FILTERS TOOLBAR */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Period Selector */}
          <div className="relative">
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="h-10 text-xs font-semibold bg-slate-50 hover:bg-slate-100/80 text-slate-800 rounded-xl px-3.5 border border-slate-200/90 shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all cursor-pointer"
            >
              <option value="today">Today</option>
              <option value="specific_date">Specific Date</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">This Month</option>
              <option value="previous_month">Previous Month</option>
              <option value="custom">Custom Range</option>
            </select>
          </div>

          {/* Specific Date input if selected */}
          {period === 'specific_date' && (
            <input
              type="date"
              value={specificDate}
              onChange={(e) => setSpecificDate(e.target.value)}
              className="h-10 text-xs font-semibold bg-white text-slate-800 rounded-xl px-3 border border-slate-200/90 shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all"
            />
          )}

          {/* Custom Date Range inputs if selected */}
          {period === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="h-10 text-xs font-semibold bg-white text-slate-800 rounded-xl px-2.5 border border-slate-200/90 shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all"
                placeholder="Start"
              />
              <span className="text-xs text-slate-400 font-medium">–</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="h-10 text-xs font-semibold bg-white text-slate-800 rounded-xl px-2.5 border border-slate-200/90 shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all"
                placeholder="End"
              />
            </div>
          )}

          {/* Employee Selector */}
          <div className="relative">
            <select
              value={selectedEmployeeId}
              onChange={(e) => setSelectedEmployeeId(e.target.value)}
              className="h-10 text-xs font-semibold bg-slate-50 hover:bg-slate-100/80 text-slate-800 rounded-xl px-3.5 border border-slate-200/90 shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all cursor-pointer max-w-[160px] truncate"
            >
              <option value="">All Employees</option>
              {data?.filter_options?.employees?.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({emp.employee_id})
                </option>
              ))}
            </select>
          </div>

          {/* Project Selector */}
          {data?.filter_options?.projects && data.filter_options.projects.length > 0 && (
            <div className="relative">
              <select
                value={selectedProject}
                onChange={(e) => setSelectedProject(e.target.value)}
                className="h-10 text-xs font-semibold bg-slate-50 hover:bg-slate-100/80 text-slate-800 rounded-xl px-3.5 border border-slate-200/90 shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all cursor-pointer max-w-[150px] truncate"
              >
                <option value="">All Projects</option>
                {data.filter_options.projects.map((prj) => (
                  <option key={prj} value={prj}>
                    {prj}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Clear Filters */}
          {isFilterActive && (
            <button
              onClick={handleClearFilters}
              className="h-10 px-3 text-xs font-bold text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl border border-slate-200 transition-all flex items-center gap-1"
              title="Reset filters to default"
            >
              <RefreshCw size={13} />
              Clear
            </button>
          )}

          {/* Export Button */}
          <button
            onClick={handleExportCsv}
            disabled={loading || !data}
            className="h-10 px-4 text-xs font-bold bg-white text-slate-700 hover:bg-slate-50 active:bg-slate-100 rounded-xl border border-slate-200/90 shadow-sm transition-all flex items-center gap-2 disabled:opacity-50"
          >
            <Download size={14} className="text-slate-500" />
            <span>Export</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium flex items-center gap-2">
          <AlertTriangle size={18} />
          {errorMsg}
        </div>
      )}

      {/* SUMMARY CARDS (6 in a row / responsive grid) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        {/* Card 1: Working Now */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
              Working Now
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {data?.summary?.working_now_text || '—'}
            </div>
            <div className="flex items-center gap-1.5 pt-0.5">
              <span className="w-2 h-2 rounded-full bg-teal-500 animate-ping"></span>
              <span className="text-[11px] font-semibold text-teal-700">Live Clocked-in</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-600 shadow-sm shrink-0">
            <Users size={22} />
          </div>
        </div>

        {/* Card 2: Work Time */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
              {period === 'today' ? 'Work Time Today' : 'Work Time (Period)'}
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {data?.summary?.total_work_formatted || '0h 00m'}
            </div>
            <p className="text-[11px] font-medium text-slate-400">
              Breaks excluded
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-purple-50 border border-purple-100 flex items-center justify-center text-purple-600 shadow-sm shrink-0">
            <Clock size={22} />
          </div>
        </div>

        {/* Card 3: Tasks Completed */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
              {period === 'today' ? 'Tasks Completed Today' : 'Tasks Completed (Period)'}
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {data?.summary?.tasks_completed_text || '0 of 0'}
            </div>
            <p className="text-[11px] font-medium text-teal-600 font-semibold">
              Distinct tasks finished
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-600 shadow-sm shrink-0">
            <CheckCircle2 size={22} />
          </div>
        </div>

        {/* Card 4: Late Arrivals */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
              {period === 'monthly' ? 'Late Arrivals This Month' : 'Late Arrivals (Period)'}
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-amber-600 tracking-tight">
              {data?.summary?.late_arrivals_count ?? 0}
            </div>
            <p className="text-[11px] font-medium text-slate-400">
              Clock-in past shift grace
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-600 shadow-sm shrink-0">
            <AlertTriangle size={22} />
          </div>
        </div>

        {/* Card 5: Absent Days */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
              Absent Days (Period)
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-rose-600 tracking-tight">
              {data?.summary?.absent_days_count ?? 0}
            </div>
            <p className="text-[11px] font-medium text-slate-400">
              Working days missed
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600 shadow-sm shrink-0">
            <UserX size={22} />
          </div>
        </div>

        {/* Card 6: Half Days */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
              Half Days (Period)
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-indigo-600 tracking-tight">
              {data?.summary?.half_days_count ?? 0}
            </div>
            <p className="text-[11px] font-medium text-slate-400">
              Ended workday &lt; 8h work
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shadow-sm shrink-0">
            <Clock4 size={22} />
          </div>
        </div>
      </div>

      {/* CHARTS GRID (2x2) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* CHART 1: DAILY WORK & BREAK TIME (STACKED BAR) */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col justify-between">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900 tracking-tight">
                Daily Work & Break Time
              </h3>
              <p className="text-xs text-slate-500 font-medium">
                Breaks excluded from work time
              </p>
            </div>
            {/* Legend */}
            <div className="flex items-center gap-4 text-xs font-semibold">
              <span className="flex items-center gap-1.5 text-slate-700">
                <span className="w-3 h-3 rounded-full bg-[#0d9488]"></span>
                Work
              </span>
              <span className="flex items-center gap-1.5 text-slate-700">
                <span className="w-3 h-3 rounded-full bg-[#f59e0b]"></span>
                Break
              </span>
            </div>
          </div>

          <div className="h-[260px] w-full">
            {data?.daily_work_break && data.daily_work_break.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.daily_work_break}
                  margin={{ top: 10, right: 10, left: -15, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis
                    dataKey="day_name"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    unit="h"
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const d = payload[0].payload as DailyWorkBreakItem;
                        return (
                          <div className="bg-white p-3 rounded-xl shadow-lg border border-slate-200 text-xs space-y-1.5 z-50">
                            <div className="font-bold text-slate-900">{d.label} ({d.day_name})</div>
                            <div className="flex items-center justify-between gap-4 text-[#0d9488] font-semibold">
                              <span>Work:</span>
                              <span>{d.work_formatted} ({d.work_hours}h)</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 text-[#f59e0b] font-semibold">
                              <span>Break:</span>
                              <span>{d.break_formatted} ({d.break_hours}h)</span>
                            </div>
                            <div className="pt-1 border-t border-slate-100 flex items-center justify-between gap-4 font-bold text-slate-800">
                              <span>Total Day:</span>
                              <span>{d.total_hours}h</span>
                            </div>
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                  <Bar dataKey="work_hours" stackId="a" fill="#0d9488" radius={[0, 0, 4, 4]} />
                  <Bar dataKey="break_hours" stackId="a" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No attendance records for the selected period
              </div>
            )}
          </div>
        </div>

        {/* CHART 2: TASK STATUS (DONUT CHART) */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 tracking-tight">
              Task Status
            </h3>
            <p className="text-xs text-slate-500 font-medium">
              Real status distribution of period tasks
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-around gap-6 my-auto pt-2">
            {/* Donut with Center Count */}
            <div className="relative w-[180px] h-[180px] flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data?.task_status?.segments || []}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={80}
                    paddingAngle={3}
                    dataKey="value"
                    onClick={(entry: any) => {
                      const k = entry && entry.key != null ? String(entry.key) : null;
                      setHighlightStatus(prev => (prev === k ? null : k));
                    }}
                    cursor="pointer"
                  >
                    {data?.task_status?.segments?.map((seg) => (
                      <Cell
                        key={seg.key}
                        fill={seg.color}
                        stroke={highlightStatus === seg.key ? '#0f172a' : '#fff'}
                        strokeWidth={highlightStatus === seg.key ? 2 : 1}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value: any, name: any) => [`${value} tasks`, name]}
                    contentStyle={{ borderRadius: '12px', fontSize: '12px' }}
                  />
                </PieChart>
              </ResponsiveContainer>
              {/* Central text */}
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-2xl font-black text-slate-900 tracking-tight">
                  {data?.task_status?.total_tasks || 0}
                </span>
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  Tasks
                </span>
              </div>
            </div>

            {/* Custom Legend */}
            <div className="space-y-2.5 w-full sm:w-auto">
              {data?.task_status?.segments?.map((seg) => {
                const isSelected = highlightStatus === seg.key;
                return (
                  <div
                    key={seg.key}
                    onClick={() => setHighlightStatus(prev => prev === seg.key ? null : seg.key)}
                    className={`flex items-center justify-between sm:justify-start gap-3 p-2 rounded-xl transition-all cursor-pointer ${
                      isSelected ? 'bg-slate-100 ring-1 ring-slate-400/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-3 h-3 rounded-full" style={{ backgroundColor: seg.color }}></span>
                      <span className="text-xs font-bold text-slate-700">{seg.name}:</span>
                    </div>
                    <span className="text-xs font-semibold text-slate-900">
                      {seg.value} <span className="text-slate-400 font-normal">({seg.percentage}%)</span>
                    </span>
                  </div>
                );
              })}
              {highlightStatus && (
                <div className="pt-1 text-[11px] text-teal-600 font-semibold text-center sm:text-left cursor-pointer" onClick={() => setHighlightStatus(null)}>
                  ✕ Clear status filter
                </div>
              )}
            </div>
          </div>
        </div>

        {/* CHART 3: WORK TIME BY EMPLOYEE (HORIZONTAL BARS) */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 tracking-tight">
              Work Time by Employee
            </h3>
            <p className="text-xs text-slate-500 font-medium">
              Attendance duration in selected period (excluding breaks)
            </p>
          </div>

          <div className="h-[260px] w-full overflow-y-auto pr-1">
            {data?.work_time_by_employee && data.work_time_by_employee.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(240, data.work_time_by_employee.length * 48)}>
                <BarChart
                  layout="vertical"
                  data={data.work_time_by_employee}
                  margin={{ top: 10, right: 65, left: 10, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickLine={false}
                    unit="h"
                  />
                  <YAxis
                    dataKey="short_name"
                    type="category"
                    tick={{ fontSize: 12, fill: '#0f172a', fontWeight: 600 }}
                    axisLine={false}
                    tickLine={false}
                    width={75}
                  />
                  <Tooltip
                    formatter={(val: any, _name: any, item: any) => [
                      `${item.payload.work_formatted} (${val} hrs)`,
                      'Work Time'
                    ]}
                    contentStyle={{ borderRadius: '12px', fontSize: '12px' }}
                  />
                  <Bar
                    dataKey="work_hours"
                    fill="#0d9488"
                    radius={[0, 6, 6, 0]}
                    cursor="pointer"
                    onClick={(entry: any) => {
                      const emp = data.employee_activity.find(e => e.user_id === entry.user_id);
                      if (emp) setSelectedEmployeeForModal(emp);
                    }}
                  >
                    <LabelList
                      dataKey="work_formatted"
                      position="right"
                      style={{ fontSize: '11px', fontWeight: 700, fill: '#0f172a' }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No employee records found
              </div>
            )}
          </div>
        </div>

        {/* CHART 4: TASKS WORKED ON BY HOUR (11 INTERVALS: 9 AM–8 PM IST) */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 tracking-tight">
              Tasks Worked On by Hour
            </h3>
            <p className="text-xs text-slate-500 font-medium">
              1-hour intervals • 9 AM–8 PM • IST
            </p>
          </div>

          <div className="h-[260px] w-full">
            {data?.tasks_by_hour && data.tasks_by_hour.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.tasks_by_hour}
                  margin={{ top: 20, right: 10, left: -20, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis
                    dataKey="slot_label"
                    tick={{ fontSize: 10, fill: '#64748b', fontWeight: 600 }}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    allowDecimals={false}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const s = payload[0].payload as TaskByHourItem;
                        return (
                          <div className="bg-white p-3 rounded-xl shadow-lg border border-slate-200 text-xs space-y-2 z-50 max-w-xs">
                            <div className="font-bold text-slate-900 border-b border-slate-100 pb-1">
                              {s.full_label}
                            </div>
                            <div className="text-teal-700 font-semibold">
                              {s.distinct_tasks_count} distinct task{s.distinct_tasks_count !== 1 ? 's' : ''} worked on
                            </div>
                            {s.task_names && s.task_names.length > 0 && (
                              <div className="max-h-36 overflow-y-auto space-y-1 text-slate-600">
                                {s.task_names.map((tName, idx) => (
                                  <div key={idx} className="truncate">• {tName}</div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                  <Bar
                    dataKey="distinct_tasks_count"
                    fill="#0d9488"
                    radius={[5, 5, 0, 0]}
                  >
                    <LabelList
                      dataKey="distinct_tasks_count"
                      position="top"
                      style={{ fontSize: '11px', fontWeight: 700, fill: '#0f172a' }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No hourly task activity in the selected range
              </div>
            )}
          </div>
        </div>
      </div>

      {/* BOTTOM TABLE: EMPLOYEE ACTIVITY */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-lg font-bold text-slate-900 tracking-tight">
              Employee Activity
            </h3>
            <p className="text-xs text-slate-500 font-medium">
              Breaks excluded from work time • Per-employee IST shifts (8h work + 1h break)
            </p>
          </div>
          {highlightStatus && (
            <div className="text-xs font-semibold px-3 py-1 bg-purple-50 text-purple-700 border border-purple-200 rounded-lg flex items-center gap-1.5">
              <span>Filtered by status: <strong>{highlightStatus}</strong></span>
              <button onClick={() => setHighlightStatus(null)} className="hover:text-purple-900">✕</button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/70 border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="py-3.5 px-4 sm:px-6">Employee</th>
                <th className="py-3.5 px-4">Current Task</th>
                <th className="py-3.5 px-4">Reported Project Status</th>
                <th className="py-3.5 px-4">
                  {period === 'today' ? 'Work Today' : 'Work Time'}
                </th>
                <th className="py-3.5 px-4">Late Days</th>
                <th className="py-3.5 px-4">Half Days</th>
                <th className="py-3.5 px-4">Absent Days</th>
                <th className="py-3.5 px-4">Days With 8h Work</th>
                <th className="py-3.5 px-4 text-center">View</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
              {filteredEmployeeActivity.length > 0 ? (
                filteredEmployeeActivity.map((emp) => {
                  let statusBadgeClass = 'bg-slate-50 text-slate-600 border-slate-200';
                  if (emp.reported_project_status === 'IN_PROGRESS') {
                    statusBadgeClass = 'bg-sky-50 text-sky-700 border-sky-200';
                  } else if (emp.reported_project_status === 'JUST_STARTED') {
                    statusBadgeClass = 'bg-purple-50 text-purple-700 border-purple-200';
                  } else if (emp.reported_project_status === 'COMPLETED') {
                    statusBadgeClass = 'bg-emerald-50 text-emerald-700 border-emerald-200';
                  }

                  return (
                    <tr key={emp.user_id} className="hover:bg-slate-50/80 transition-colors">
                      {/* Employee */}
                      <td className="py-3.5 px-4 sm:px-6">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center font-bold text-xs uppercase border border-slate-200">
                            {emp.name.charAt(0) || 'U'}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900">{emp.name}</div>
                            <div className="text-xs text-slate-400 font-medium">{emp.employee_id} • {emp.department}</div>
                          </div>
                        </div>
                      </td>

                      {/* Current Task */}
                      <td className="py-3.5 px-4">
                        {emp.current_task !== '—' ? (
                          <div className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-teal-500 animate-pulse"></span>
                            <span className="font-bold text-slate-800 truncate max-w-[180px]" title={emp.current_task}>
                              {emp.current_task}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400 font-normal">—</span>
                        )}
                      </td>

                      {/* Reported Project Status */}
                      <td className="py-3.5 px-4">
                        {emp.reported_project_status ? (
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${statusBadgeClass}`}>
                            {emp.reported_project_status_display}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs font-normal">Not Reported</span>
                        )}
                      </td>

                      {/* Work Today / Work Period */}
                      <td className="py-3.5 px-4 font-bold text-slate-900">
                        {emp.work_formatted}
                      </td>

                      {/* Late Days */}
                      <td className="py-3.5 px-4 font-semibold text-slate-700">
                        {emp.late_days_count > 0 ? (
                          <span className="text-amber-600 font-bold">{emp.late_days_count}</span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>

                      {/* Half Days */}
                      <td className="py-3.5 px-4 font-semibold text-slate-700">
                        {(emp.half_days_count ?? 0) > 0 ? (
                          <span className="text-indigo-600 font-bold">{emp.half_days_count}</span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>

                      {/* Absent Days */}
                      <td className="py-3.5 px-4 font-semibold text-slate-700">
                        {(emp.absent_days_count ?? 0) > 0 ? (
                          <span className="text-rose-600 font-bold">{emp.absent_days_count}</span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>

                      {/* Days with 8h Work */}
                      <td className="py-3.5 px-4 font-semibold text-slate-700">
                        {(emp.eight_hour_days_count ?? emp.nine_hour_days_count) > 0 ? (
                          <span className="text-teal-700 font-bold">{emp.eight_hour_days_count ?? emp.nine_hour_days_count}</span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>

                      {/* View Details Action */}
                      <td className="py-3.5 px-4 text-center">
                        <button
                          onClick={() => setSelectedEmployeeForModal(emp)}
                          className="w-8 h-8 rounded-lg text-purple-600 hover:text-purple-700 hover:bg-purple-50 transition-colors inline-flex items-center justify-center"
                          title="View Employee Activity Details"
                        >
                          <Eye size={18} />
                        </button>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400 text-xs">
                    No employees matching current filters
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* EMPLOYEE DETAIL MODAL */}
      {selectedEmployeeForModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-teal-50 border border-teal-100 text-teal-700 flex items-center justify-center font-black text-lg uppercase shadow-sm">
                  {selectedEmployeeForModal.name.charAt(0)}
                </div>
                <div>
                  <h3 className="text-xl font-bold text-slate-900">
                    {selectedEmployeeForModal.name}
                  </h3>
                  <p className="text-xs text-slate-500 font-medium">
                    {selectedEmployeeForModal.employee_id} • {selectedEmployeeForModal.department} • {selectedEmployeeForModal.email}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedEmployeeForModal(null)}
                className="w-9 h-9 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors flex items-center justify-center"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 p-6 border-b border-slate-100 bg-white">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Total Work</span>
                <span className="text-lg font-extrabold text-slate-900">{selectedEmployeeForModal.work_formatted}</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Reported Status</span>
                <span className="text-sm font-bold text-sky-700 block mt-0.5">{selectedEmployeeForModal.reported_project_status_display}</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Late Days</span>
                <span className="text-lg font-extrabold text-amber-600">{selectedEmployeeForModal.late_days_count}</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Half Days</span>
                <span className="text-lg font-extrabold text-indigo-600">{selectedEmployeeForModal.half_days_count ?? 0}</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Absent Days</span>
                <span className="text-lg font-extrabold text-rose-600">{selectedEmployeeForModal.absent_days_count ?? 0}</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">8h Work Days</span>
                <span className="text-lg font-extrabold text-teal-700">{selectedEmployeeForModal.eight_hour_days_count ?? selectedEmployeeForModal.nine_hour_days_count}</span>
              </div>
            </div>

            {/* Modal Sub-Tabs */}
            <div className="flex items-center gap-2 px-6 pt-3 border-b border-slate-100 bg-slate-50/30">
              <button
                onClick={() => setModalTab('attendance')}
                className={`pb-2.5 text-xs font-bold border-b-2 transition-all ${
                  modalTab === 'attendance'
                    ? 'border-teal-600 text-teal-700'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                Date-wise Attendance ({selectedEmployeeForModal.detailed_days.length})
              </button>
              <button
                onClick={() => setModalTab('tasks')}
                className={`pb-2.5 text-xs font-bold border-b-2 transition-all ${
                  modalTab === 'tasks'
                    ? 'border-teal-600 text-teal-700'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                Tasks In Period ({selectedEmployeeForModal.tasks.length})
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto max-h-[50vh]">
              {modalTab === 'attendance' ? (
                selectedEmployeeForModal.detailed_days.length > 0 ? (
                  <div className="divide-y divide-slate-100">
                    {selectedEmployeeForModal.detailed_days.map((day, idx) => (
                      <div key={idx} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-bold text-slate-900">{day.date_display} ({day.day_name})</div>
                          <div className="text-slate-500 text-[11px] mt-0.5">
                            Clock-in: <span className="font-semibold text-slate-700">{day.start_time_display}</span> • Clock-out: <span className="font-semibold text-slate-700">{day.end_time_display}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="text-right">
                            <span className="font-bold text-slate-900">{day.work_formatted} work</span>
                            {day.break_seconds > 0 && (
                              <div className="text-slate-400 text-[10px]">({day.break_formatted} break)</div>
                            )}
                          </div>
                          {day.is_late && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                              Late
                            </span>
                          )}
                          {day.is_half_day && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                              Half Day
                            </span>
                          )}
                          {day.is_absent && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              Absent
                            </span>
                          )}
                          {(day.is_eight_hours ?? day.is_nine_hours) && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-teal-50 text-teal-700 border border-teal-200">
                              8h Met
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-8 text-xs text-slate-400">
                    No daily attendance records found for this period
                  </div>
                )
              ) : (
                selectedEmployeeForModal.tasks.length > 0 ? (
                  <div className="divide-y divide-slate-100">
                    {selectedEmployeeForModal.tasks.map((task, idx) => (
                      <div key={idx} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-bold text-slate-900">{task.task_name}</div>
                          <div className="text-slate-500 text-[11px] mt-0.5">Project: {task.project_name}</div>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-bold text-slate-900">{task.duration_formatted}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            task.status === 'COMPLETED'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-sky-50 text-sky-700 border-sky-200'
                          }`}>
                            {task.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-8 text-xs text-slate-400">
                    No task records recorded in this period
                  </div>
                )
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-slate-100 flex justify-end bg-slate-50">
              <button
                onClick={() => setSelectedEmployeeForModal(null)}
                className="px-5 py-2 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 rounded-xl border border-slate-200 shadow-sm transition-all"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
