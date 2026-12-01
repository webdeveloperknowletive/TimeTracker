import { useEffect, useState } from 'react';
import { Calendar, Download, FileSpreadsheet, FolderKanban, RefreshCw, Users, AlertCircle } from 'lucide-react';
import api from '../lib/api';

interface EmployeeOption {
  id: number;
  name: string;
  employee_id?: string;
  email?: string;
}

interface ProjectOption {
  project_id: string;
  name: string;
}

interface MonthlyHourlyExportBarProps {
  employees: EmployeeOption[];
  defaultEmployeeId?: string;
  defaultProject?: string;
}

const MONTH_OPTIONS = [
  { value: 1, label: 'January' },
  { value: 2, label: 'February' },
  { value: 3, label: 'March' },
  { value: 4, label: 'April' },
  { value: 5, label: 'May' },
  { value: 6, label: 'June' },
  { value: 7, label: 'July' },
  { value: 8, label: 'August' },
  { value: 9, label: 'September' },
  { value: 10, label: 'October' },
  { value: 11, label: 'November' },
  { value: 12, label: 'December' },
];

export default function MonthlyHourlyExportBar({
  employees,
  defaultEmployeeId = '',
  defaultProject = '',
}: MonthlyHourlyExportBarProps) {
  const now = new Date();
  const currentYear = now.getFullYear();

  const [selectedMonth, setSelectedMonth] = useState<number>(now.getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>(defaultEmployeeId);
  const [selectedProject, setSelectedProject] = useState<string>(defaultProject);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const yearOptions = [currentYear - 2, currentYear - 1, currentYear, currentYear + 1];

  useEffect(() => {
    let active = true;
    api
      .get('/projects/?period=all')
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res.data?.projects) ? res.data.projects : [];
        const unique = new Map<string, ProjectOption>();
        list.forEach((p: any) => {
          if (p?.name && !unique.has(p.name)) {
            unique.set(p.name, { project_id: p.project_id || p.name, name: p.name });
          }
        });
        setProjects(Array.from(unique.values()).sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch(() => {
        // Non-fatal; All Projects option still works
      });
    return () => {
      active = false;
    };
  }, []);

  const handleMonthlyExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportError(null);

    try {
      const token = localStorage.getItem('token');
      const params = new URLSearchParams();
      params.append('year', String(selectedYear));
      params.append('month', String(selectedMonth));
      if (selectedEmployeeId) params.append('employee_id', selectedEmployeeId);
      if (selectedProject) params.append('project', selectedProject);

      const url = `${api.defaults.baseURL}/admin/tasks/hourly-report/monthly-export/?${params.toString()}`;
      const res = await fetch(url, {
        headers: { Authorization: `Token ${token}` },
      });

      if (!res.ok) {
        let msg = 'Failed to generate monthly Excel workbook.';
        try {
          const errJson = await res.json();
          if (errJson?.error) msg = errJson.error;
        } catch {
          // ignore non-JSON error body
        }
        throw new Error(msg);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
      const fallbackName = `monthly_hourly_task_report_${selectedYear}_${String(selectedMonth).padStart(2, '0')}.xlsx`;
      const filename = filenameMatch?.[1] || fallbackName;

      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(downloadUrl);
    } catch (err: any) {
      setExportError(err?.message || 'Failed to download monthly Excel report.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="clay-card p-4 sm:p-5 border border-indigo-200/70 bg-gradient-to-r from-indigo-50/50 via-white to-emerald-50/40 space-y-3">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-xl bg-indigo-600 text-white shadow-xs shrink-0">
            <FileSpreadsheet size={18} />
          </div>
          <div>
            <h4 className="text-sm font-bold text-slate-900">
              Monthly Hourly Task Report Export (.xlsx)
            </h4>
            <p className="text-[11px] text-slate-500 font-medium">
              Download a full-month workbook with Monthly Summary and date-wise hourly task breakdowns (IST).
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleMonthlyExport}
          disabled={exporting}
          className="clay-btn px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-700 hover:to-emerald-700 shadow-sm flex items-center justify-center gap-2 shrink-0 disabled:opacity-60"
        >
          {exporting ? (
            <>
              <RefreshCw size={14} className="animate-spin" />
              <span>Generating Monthly Excel...</span>
            </>
          ) : (
            <>
              <Download size={14} />
              <span>Export Monthly Excel (.xlsx)</span>
            </>
          )}
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1 flex items-center gap-1">
            <Calendar size={12} className="text-indigo-600" />
            <span>Month</span>
          </label>
          <select
            aria-label="Monthly Export Month"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(Number(e.target.value))}
            className="clay-input w-full text-xs font-semibold py-2"
          >
            {MONTH_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1 flex items-center gap-1">
            <Calendar size={12} className="text-indigo-600" />
            <span>Year</span>
          </label>
          <select
            aria-label="Monthly Export Year"
            value={selectedYear}
            onChange={(e) => setSelectedYear(Number(e.target.value))}
            className="clay-input w-full text-xs font-mono font-semibold py-2"
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1 flex items-center gap-1">
            <Users size={12} className="text-teal-600" />
            <span>Employee</span>
          </label>
          <select
            aria-label="Monthly Export Employee"
            value={selectedEmployeeId}
            onChange={(e) => setSelectedEmployeeId(e.target.value)}
            className="clay-input w-full text-xs py-2"
          >
            <option value="">All Employees</option>
            {employees.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} {u.employee_id ? `[${u.employee_id}]` : u.email ? `(${u.email})` : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1 flex items-center gap-1">
            <FolderKanban size={12} className="text-amber-600" />
            <span>Project</span>
          </label>
          <select
            aria-label="Monthly Export Project"
            value={selectedProject}
            onChange={(e) => setSelectedProject(e.target.value)}
            className="clay-input w-full text-xs py-2"
          >
            <option value="">All Projects</option>
            {projects.map((p) => (
              <option key={p.project_id} value={p.project_id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {exportError && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-2 font-medium">
          <div className="flex items-center gap-2">
            <AlertCircle size={15} className="text-rose-600 shrink-0" />
            <span>{exportError}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportError(null)}
            className="text-[11px] font-bold text-rose-700 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
