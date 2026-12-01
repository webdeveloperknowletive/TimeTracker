import { useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Users, Download, LogOut, Clock, Shield, Search, 
  Plus, Edit2, AlertTriangle, FileSpreadsheet,
  Calendar, Activity,
  FolderKanban, ListTodo, RefreshCw, KeyRound, Copy,
  CheckCircle2, UserCheck, UserX, Bell, Link2, TrendingUp,
  X, Filter, CheckCircle, Eye, EyeOff, Menu, FolderGit2, Sparkles,
  ChevronLeft, ChevronRight, AlertCircle, LayoutDashboard
} from 'lucide-react';
import api from '../lib/api';
import DailyTaskAnalyticsDashboard from '../components/DailyTaskAnalyticsDashboard';
import RechartsAnalyticsDashboard from '../components/RechartsAnalyticsDashboard';
import HourlyEmployeeTaskReport from '../components/HourlyEmployeeTaskReport';
import MonthlyHourlyExportBar from '../components/MonthlyHourlyExportBar';
import EmployeeAttendanceDetailView from '../components/EmployeeAttendanceDetailView';
import type { TaskCountFilterKey } from '../components/TaskCountSummaryCards';
import AdminProjectProgress from '../components/AdminProjectProgress';
import AdminTeamOverview from '../components/AdminTeamOverview';
import { formatHumanReadableDuration, formatShiftSlot } from '../utils/formatters';

const SHIFT_PRESETS = [
  { id: '10:00-19:00', label: '10:00 AM – 07:00 PM (9 hrs • Office Default)', inTime: '10:00', outTime: '19:00' },
  { id: '08:00-17:00', label: '08:00 AM – 05:00 PM (9 hrs • Morning Shift)', inTime: '08:00', outTime: '17:00' },
  { id: '09:00-18:00', label: '09:00 AM – 06:00 PM (9 hrs • Early Shift)', inTime: '09:00', outTime: '18:00' },
  { id: '09:30-18:30', label: '09:30 AM – 06:30 PM (9 hrs • General Shift)', inTime: '09:30', outTime: '18:30' },
  { id: '10:30-19:30', label: '10:30 AM – 07:30 PM (9 hrs • Mid Morning)', inTime: '10:30', outTime: '19:30' },
  { id: '13:00-22:00', label: '01:00 PM – 10:00 PM (9 hrs • Evening Shift)', inTime: '13:00', outTime: '22:00' },
  { id: '21:00-06:00', label: '09:00 PM – 06:00 AM (9 hrs • Night / Next Day)', inTime: '21:00', outTime: '06:00' },
  { id: 'CUSTOM', label: 'Custom Time Slot...', inTime: '', outTime: '' },
];

function addHoursToHHMM(timeStr: string, hoursToAdd = 9): string {
  const parts = (timeStr || '').split(':');
  if (parts.length < 2) return '';
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return '';
  const totalMinutes = ((h * 60 + m) + hoursToAdd * 60) % (24 * 60);
  const outH = Math.floor(totalMinutes / 60).toString().padStart(2, '0');
  const outM = (totalMinutes % 60).toString().padStart(2, '0');
  return `${outH}:${outM}`;
}

function getTodayIsoDate(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function Admin() {
  const [activeTab, setActiveTab] = useState<'overview' | 'attendance' | 'tasks' | 'projects' | 'reports' | 'analytics' | 'users' | 'invitations'>('overview');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  
  // Overview data
  const [dashboardData, setDashboardData] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');

  // Attendance local search & filter
  const [attendanceSearch, setAttendanceSearch] = useState<string>('');
  const [attendanceDeptFilter, setAttendanceDeptFilter] = useState<string>('');
  const [attendanceStatusFilter, setAttendanceStatusFilter] = useState<string>('ALL');

  // Admin Live vs Monthly Attendance view
  const [attendanceSubView, setAttendanceSubView] = useState<'live' | 'monthly'>('live');
  const [adminAttendanceMonth, setAdminAttendanceMonth] = useState<number>(new Date().getMonth() + 1);
  const [adminAttendanceYear, setAdminAttendanceYear] = useState<number>(new Date().getFullYear());
  const [adminMonthlyAttendanceData, setAdminMonthlyAttendanceData] = useState<any>(null);
  const [loadingAdminMonthlyAttendance, setLoadingAdminMonthlyAttendance] = useState<boolean>(false);
  const [monthlySearch, setMonthlySearch] = useState<string>('');
  const [monthlyDeptFilter, setMonthlyDeptFilter] = useState<string>('');
  const [selectedEmployeeMonthlyDetails, setSelectedEmployeeMonthlyDetails] = useState<any | null>(null);
  const [monthlyDetailTab, setMonthlyDetailTab] = useState<'all' | 'late' | 'early' | 'nine_hours'>('all');
  const [showEmployeeMonthlyModal, setShowEmployeeMonthlyModal] = useState<boolean>(false);
  const [selectedDetailEmployee, setSelectedDetailEmployee] = useState<any | null>(null);

  // Invitations & Onboarding state
  const [invitationsList, setInvitationsList] = useState<any[]>([]);
  const [showCreateInviteModal, setShowCreateInviteModal] = useState<boolean>(false);
  const [inviteFormData, setInviteFormData] = useState({
    recipient_email: '',
    days_valid: 7,
    notes: '',
    code: ''
  });
  const [createdInviteResult, setCreatedInviteResult] = useState<any>(null);
  const [copyFeedback, setCopyFeedback] = useState<string>('');

  // Admin Notifications
  const [notificationsList, setNotificationsList] = useState<any[]>([]);
  const [unreadNotifCount, setUnreadNotifCount] = useState<number>(0);
  const [showNotifDropdown, setShowNotifDropdown] = useState<boolean>(false);

  // Daily Tasks Report state & filters
  const [taskModuleView, setTaskModuleView] = useState<'summary' | 'hourly'>('summary');
  const [taskReportDate, setTaskReportDate] = useState<string>(getTodayIsoDate());
  const [taskFilterEmpId, setTaskFilterEmpId] = useState<string>('');
  const [taskFilterProject, setTaskFilterProject] = useState<string>('');
  const [taskReportData, setTaskReportData] = useState<any>({
    date: getTodayIsoDate(),
    tasks: [],
    by_employee: [],
    by_project_and_employee: [],
    summary: { total_tasks: 0, active_in_progress: 0, completed: 0, total_seconds: 0, total_hours: 0 }
  });
  const [loadingTaskReport, setLoadingTaskReport] = useState<boolean>(false);
  const [dailyTaskCardFilter, setDailyTaskCardFilter] = useState<TaskCountFilterKey | null>(null);
  
  // Reports filter & data
  const [reports, setReports] = useState<any[]>([]);
  const [reportsSummary, setReportsSummary] = useState<any>(null);
  const [loadingReports, setLoadingReports] = useState<boolean>(false);
  const [reportsError, setReportsError] = useState<string>('');
  const [reportDateMode, setReportDateMode] = useState<'range' | 'month'>('range');
  const [reportYear, setReportYear] = useState<string>('2026');
  const [reportMonth, setReportMonth] = useState<string>('10');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [filterDept, setFilterDept] = useState<string>('');
  const [filterEmpId, setFilterEmpId] = useState<string>('');
  const [reportFilterProject, setReportFilterProject] = useState<string>('');
  const [reportFilterTask, setReportFilterTask] = useState<string>('');

  // Race condition sequence refs for rapid filter updates
  const reportsReqSeqRef = useRef(0);
  const taskReportsReqSeqRef = useRef(0);

  // User management data & modal
  const [usersList, setUsersList] = useState<any[]>([]);
  const [userSearchQuery, setUserSearchQuery] = useState<string>('');
  const [showAddUserModal, setShowAddUserModal] = useState<boolean>(false);
  const [editUserData, setEditUserData] = useState<any>(null);
  const [showUserPassword, setShowUserPassword] = useState<boolean>(false);
  const [userFormData, setUserFormData] = useState({
    username: '',
    first_name: '',
    last_name: '',
    email: '',
    department: '',
    designation: '',
    role: 'EMPLOYEE',
    password: '',
    slot_in_time: '10:00',
    slot_out_time: '19:00',
    grace_minutes: 5
  });
  const [shiftPreset, setShiftPreset] = useState<string>('10:00-19:00');
  const [designationChoice, setDesignationChoice] = useState<string>('Software Developer');
  const [customDesignation, setCustomDesignation] = useState<string>('');

  const handleOpenAddUserModal = () => {
    setEditUserData(null);
    setUserFormData({
      username: '',
      first_name: '',
      last_name: '',
      email: '',
      department: '',
      designation: 'Software Developer',
      role: 'EMPLOYEE',
      password: '',
      slot_in_time: '10:00',
      slot_out_time: '19:00',
      grace_minutes: 5
    });
    setShiftPreset('10:00-19:00');
    setDesignationChoice('Software Developer');
    setCustomDesignation('');
    setShowUserPassword(false);
    setShowAddUserModal(true);
  };

  const handleOpenEditUserModal = (u: any) => {
    setEditUserData(u);
    const desig = (u.designation || '').trim();
    let choice = '';
    let custom = '';
    if (desig === 'Software Developer' || desig === 'HR' || desig === 'Data Analyst') {
      choice = desig;
    } else if (!desig) {
      choice = '';
    } else {
      choice = 'OTHER';
      custom = desig;
    }
    setDesignationChoice(choice);
    setCustomDesignation(custom);

    const inTime = u.slot_in_time || '10:00';
    const outTime = u.slot_out_time || '19:00';
    const grace = u.grace_minutes != null ? u.grace_minutes : 5;
    const matchedPreset = SHIFT_PRESETS.find(p => p.id !== 'CUSTOM' && p.inTime === inTime && p.outTime === outTime);
    setShiftPreset(matchedPreset ? matchedPreset.id : 'CUSTOM');

    setUserFormData({
      username: u.username || '',
      first_name: u.first_name || '',
      last_name: u.last_name || '',
      email: u.email || '',
      department: u.department || '',
      designation: desig,
      role: u.role || 'EMPLOYEE',
      password: '',
      slot_in_time: inTime,
      slot_out_time: outTime,
      grace_minutes: grace
    });
    setShowUserPassword(false);
    setShowAddUserModal(true);
  };

  const handleDesignationChoiceChange = (newChoice: string) => {
    setDesignationChoice(newChoice);
    if (newChoice === 'OTHER') {
      setUserFormData((prev) => ({ ...prev, designation: customDesignation.trim() }));
    } else {
      setUserFormData((prev) => ({ ...prev, designation: newChoice }));
    }
  };

  const handleCustomDesignationChange = (val: string) => {
    setCustomDesignation(val);
    setUserFormData((prev) => ({ ...prev, designation: val }));
  };

  // Correction modal
  const [showCorrectionModal, setShowCorrectionModal] = useState<boolean>(false);
  const [correctionForm, setCorrectionForm] = useState({
    event_id: '',
    new_event_type: 'START_WORK',
    new_timestamp: '',
    reason: ''
  });

  const navigate = useNavigate();
  const currentUser = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('user') || '{}');
    } catch {
      return {};
    }
  }, []);

  useEffect(() => {
    if (currentUser.role !== 'ADMIN') {
      navigate('/');
      return;
    }
    loadAllAdminData();
  }, [currentUser, navigate]);

  // Silent live-attendance polling while viewing Live Attendance (avoids duplicate/background requests)
  const livePollInFlightRef = useRef<boolean>(false);
  useEffect(() => {
    if (currentUser.role !== 'ADMIN' || activeTab !== 'attendance' || attendanceSubView !== 'live') {
      return;
    }

    const refreshLiveAttendance = async () => {
      if (document.hidden || livePollInFlightRef.current) return;
      livePollInFlightRef.current = true;
      try {
        const dashRes = await api.get('/admin/dashboard/');
        setDashboardData(dashRes.data);
      } catch {
        // Keep existing dashboard data if transient poll fails
      } finally {
        livePollInFlightRef.current = false;
      }
    };

    const intervalId = setInterval(refreshLiveAttendance, 15000);
    window.addEventListener('focus', refreshLiveAttendance);
    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', refreshLiveAttendance);
    };
  }, [currentUser.role, activeTab, attendanceSubView]);

  const loadAllAdminData = async () => {
    setLoading(true);
    try {
      // 1. Critical initial render: overview attendance dashboard
      const dashRes = await api.get('/admin/dashboard/');
      setDashboardData(dashRes.data);
      setErrorMsg('');
      setLoading(false);

      // 2. Secondary data loads asynchronously in the background without blocking the UI
      Promise.all([
        api.get('/admin/users/').catch(() => ({ data: { users: [] } })),
        api.get('/admin/invitations/').catch(() => ({ data: { invitations: [] } })),
        api.get('/admin/notifications/').catch(() => ({ data: { notifications: [], unread_count: 0 } }))
      ]).then(([usersRes, invRes, notifRes]) => {
        setUsersList(usersRes.data?.users || []);
        setInvitationsList(invRes.data?.invitations || []);
        setNotificationsList(notifRes.data?.notifications || []);
        setUnreadNotifCount(notifRes.data?.unread_count || 0);
      });

      // Also refresh monthly attendance if loaded
      loadAdminMonthlyAttendance();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to load administrator data.');
      setLoading(false);
    }
  };

  const loadAdminMonthlyAttendance = async (yr?: number, mth?: number) => {
    const targetY = yr ?? adminAttendanceYear;
    const targetM = mth ?? adminAttendanceMonth;
    setLoadingAdminMonthlyAttendance(true);
    try {
      const res = await api.get(`/admin/attendance/monthly-summary/?year=${targetY}&month=${targetM}`);
      setAdminMonthlyAttendanceData(res.data);
    } catch (err: any) {
      console.error('Failed to load admin monthly attendance', err);
    } finally {
      setLoadingAdminMonthlyAttendance(false);
    }
  };

  const handlePrevAdminMonth = () => {
    let newM = adminAttendanceMonth - 1;
    let newY = adminAttendanceYear;
    if (newM < 1) {
      newM = 12;
      newY -= 1;
    }
    setAdminAttendanceMonth(newM);
    setAdminAttendanceYear(newY);
    loadAdminMonthlyAttendance(newY, newM);
  };

  const handleNextAdminMonth = () => {
    let newM = adminAttendanceMonth + 1;
    let newY = adminAttendanceYear;
    if (newM > 12) {
      newM = 1;
      newY += 1;
    }
    setAdminAttendanceMonth(newM);
    setAdminAttendanceYear(newY);
    loadAdminMonthlyAttendance(newY, newM);
  };

  const handleOpenEmployeeMonthlyDetails = (emp: any, initialTab: 'all' | 'late' | 'early' | 'nine_hours' = 'all') => {
    setSelectedEmployeeMonthlyDetails(emp);
    setMonthlyDetailTab(initialTab);
    setShowEmployeeMonthlyModal(true);
  };

  const loadReports = async () => {
    if (reportDateMode === 'range' && startDate && endDate && startDate > endDate) {
      setErrorMsg('Invalid date range: Start date cannot be after end date.');
      setReportsError('Invalid date range: Start date cannot be after end date.');
      setReports([]);
      setReportsSummary(null);
      return;
    }

    const seq = ++reportsReqSeqRef.current;
    setLoadingReports(true);
    setReportsError('');
    try {
      const params = new URLSearchParams();
      params.append('mode', reportDateMode);
      if (reportDateMode === 'month') {
        params.append('year', reportYear.trim());
        params.append('month', reportMonth.trim());
      } else {
        if (startDate) params.append('start_date', startDate.trim());
        if (endDate) params.append('end_date', endDate.trim());
      }
      if (filterDept.trim()) params.append('department', filterDept.trim());
      if (filterEmpId.trim()) params.append('employee_id', filterEmpId.trim());
      if (reportFilterProject.trim()) params.append('project', reportFilterProject.trim());
      if (reportFilterTask.trim()) params.append('task', reportFilterTask.trim());
      
      const res = await api.get(`/admin/reports/?${params.toString()}`);
      if (seq === reportsReqSeqRef.current) {
        setReports(res.data.reports || []);
        setReportsSummary(res.data.summary || null);
        setReportsError('');
        setErrorMsg('');
      }
    } catch (err: any) {
      if (seq === reportsReqSeqRef.current) {
        const msg = err.response?.data?.error || 'Failed to fetch attendance reports.';
        setErrorMsg(msg);
        setReportsError(msg);
        setReports([]);
        setReportsSummary(null);
      }
    } finally {
      if (seq === reportsReqSeqRef.current) {
        setLoadingReports(false);
      }
    }
  };

  useEffect(() => {
    if (activeTab === 'reports') {
      loadReports();
    }
  }, [activeTab, reportDateMode, reportYear, reportMonth, startDate, endDate, filterDept, filterEmpId, reportFilterProject, reportFilterTask]);

  const loadTaskReport = async () => {
    const seq = ++taskReportsReqSeqRef.current;
    setLoadingTaskReport(true);
    try {
      const params = new URLSearchParams();
      if (taskReportDate) params.append('date', taskReportDate.trim());
      if (taskFilterEmpId) params.append('employee_id', taskFilterEmpId.trim());
      if (taskFilterProject.trim()) params.append('project', taskFilterProject.trim());

      const res = await api.get(`/admin/tasks/report/?${params.toString()}`);
      if (seq === taskReportsReqSeqRef.current) {
        setTaskReportData(res.data);
      }
    } catch (err: any) {
      if (seq === taskReportsReqSeqRef.current) {
        setErrorMsg(err.response?.data?.error || 'Failed to fetch daily task report.');
      }
    } finally {
      if (seq === taskReportsReqSeqRef.current) {
        setLoadingTaskReport(false);
      }
    }
  };

  useEffect(() => {
    if (activeTab === 'tasks') {
      loadTaskReport();
    }
  }, [activeTab, taskReportDate, taskFilterEmpId, taskFilterProject]);

  const handleExportTasks = (format: 'csv' | 'xlsx') => {
    const token = localStorage.getItem('token');
    const params = new URLSearchParams();
    params.append('format', format);
    if (taskReportDate) params.append('date', taskReportDate.trim());
    if (taskFilterEmpId) params.append('employee_id', taskFilterEmpId.trim());
    if (taskFilterProject.trim()) params.append('project', taskFilterProject.trim());

    const url = `${api.defaults.baseURL}/admin/tasks/export/?${params.toString()}`;
    fetch(url, {
      headers: { Authorization: `Token ${token}` }
    })
      .then(res => res.blob())
      .then(blob => {
        const downloadUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = `daily_tasks_report_${taskReportDate || 'all'}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      })
      .catch(() => setErrorMsg('Failed to download daily task export.'));
  };

  const handleExport = (format: 'csv' | 'xlsx') => {
    if (reportDateMode === 'range' && startDate && endDate && startDate > endDate) {
      setErrorMsg('Invalid date range: Start date cannot be after end date.');
      return;
    }

    const token = localStorage.getItem('token');
    const params = new URLSearchParams();
    params.append('format', format);
    params.append('mode', reportDateMode);
    if (reportDateMode === 'month') {
      params.append('year', reportYear.trim());
      params.append('month', reportMonth.trim());
    } else {
      if (startDate) params.append('start_date', startDate.trim());
      if (endDate) params.append('end_date', endDate.trim());
    }
    if (filterDept.trim()) params.append('department', filterDept.trim());
    if (filterEmpId.trim()) params.append('employee_id', filterEmpId.trim());
    if (reportFilterProject.trim()) params.append('project', reportFilterProject.trim());
    if (reportFilterTask.trim()) params.append('task', reportFilterTask.trim());

    let empNamePrefix = 'All_Employees';
    if (filterEmpId) {
      const selectedEmp = usersList.find(u => String(u.id) === String(filterEmpId) || String(u.employee_id) === String(filterEmpId));
      if (selectedEmp) {
        const cleanName = (selectedEmp.name || selectedEmp.username || 'Employee')
          .trim()
          .replace(/[^A-Za-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '');
        if (cleanName) empNamePrefix = cleanName;
      }
    } else if (employeeOnlyList.length === 1) {
      const singleEmp = employeeOnlyList[0];
      const cleanName = (singleEmp.name || singleEmp.username || 'Employee')
        .trim()
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      if (cleanName) empNamePrefix = cleanName;
    }

    let dateRangeStr = '';
    if (reportDateMode === 'month') {
      const y = parseInt(reportYear, 10) || new Date().getFullYear();
      const m = parseInt(reportMonth, 10) || (new Date().getMonth() + 1);
      const lastDay = new Date(y, m, 0).getDate();
      const mPad = String(m).padStart(2, '0');
      dateRangeStr = `${y}-${mPad}-01_to_${y}-${mPad}-${String(lastDay).padStart(2, '0')}`;
    } else if (startDate && endDate) {
      dateRangeStr = `${startDate}_to_${endDate}`;
    } else if (startDate) {
      dateRangeStr = `${startDate}_to_${startDate}`;
    } else {
      const today = new Date();
      const past7 = new Date();
      past7.setDate(today.getDate() - 6);
      const fmt = (d: Date) => d.toISOString().split('T')[0];
      dateRangeStr = `${fmt(past7)}_to_${fmt(today)}`;
    }

    const defaultFilename = `${empNamePrefix}_Time_Report_${dateRangeStr}.${format}`;
    const url = `${api.defaults.baseURL}/admin/reports/export/?${params.toString()}`;
    
    fetch(url, {
      headers: { Authorization: `Token ${token}` }
    })
      .then(res => {
        let filename = defaultFilename;
        const disposition = res.headers.get('Content-Disposition') || res.headers.get('content-disposition');
        if (disposition && disposition.indexOf('filename=') !== -1) {
          const matches = /filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/.exec(disposition);
          if (matches != null && matches[1]) {
            filename = matches[1].replace(/['"]/g, '').trim();
          }
        }
        return res.blob().then(blob => ({ blob, filename }));
      })
      .then(({ blob, filename }) => {
        const downloadUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 1000);
      })
      .catch(() => setErrorMsg('Failed to download export.'));
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (designationChoice === 'OTHER' && !customDesignation.trim()) {
      setErrorMsg('Please specify a custom designation or select Unspecified.');
      return;
    }

    const finalDesignation = designationChoice === 'OTHER' ? customDesignation.trim() : designationChoice;
    const finalFormData = {
      ...userFormData,
      designation: finalDesignation
    };

    try {
      if (editUserData) {
        const patchData = { ...finalFormData };
        if (!patchData.password) {
          delete (patchData as any).password;
        }
        await api.patch(`/admin/users/${editUserData.id}/`, patchData);
        setSuccessMsg(`User "${editUserData.name || editUserData.username}" updated successfully.`);
      } else {
        const payload = {
          ...finalFormData,
          username: (finalFormData.username || finalFormData.email || `${finalFormData.first_name.toLowerCase()}`).trim()
        };
        await api.post('/admin/users/', payload);
        setSuccessMsg('New user created successfully.');
      }
      setShowAddUserModal(false);
      setShowUserPassword(false);
      setEditUserData(null);
      setUserFormData({
        username: '',
        first_name: '',
        last_name: '',
        email: '',
        department: '',
        designation: '',
        role: 'EMPLOYEE',
        password: '',
        slot_in_time: '10:00',
        slot_out_time: '19:00',
        grace_minutes: 5
      });
      setShiftPreset('10:00-19:00');
      setDesignationChoice('Software Developer');
      setCustomDesignation('');
      loadAllAdminData();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to save user details.');
    }
  };

  const handleToggleUserActive = async (user: any) => {
    try {
      await api.patch(`/admin/users/${user.id}/`, { is_active: !user.is_active });
      loadAllAdminData();
    } catch (err: any) {
      setErrorMsg('Failed to change user status.');
    }
  };

  const handleApproveUser = async (userId: number) => {
    try {
      await api.post(`/admin/users/${userId}/approve/`);
      loadAllAdminData();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to approve user.');
    }
  };

  const handleRejectUser = async (userId: number) => {
    if (!window.confirm('Are you sure you want to reject this employee registration request?')) return;
    try {
      await api.post(`/admin/users/${userId}/reject/`);
      loadAllAdminData();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to reject user.');
    }
  };

  const handleCreateInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.post('/admin/invitations/', inviteFormData);
      setCreatedInviteResult(res.data.invitation);
      setShowCreateInviteModal(false);
      setInviteFormData({ recipient_email: '', days_valid: 7, notes: '', code: '' });
      loadAllAdminData();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to create invitation.');
    }
  };

  const handleRevokeInvitation = async (invId: number) => {
    if (!window.confirm('Are you sure you want to revoke this invitation code? It will no longer allow any signups.')) return;
    try {
      await api.post(`/admin/invitations/${invId}/revoke/`);
      loadAllAdminData();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to revoke invitation.');
    }
  };

  const handleMarkNotificationsRead = async () => {
    try {
      await api.post('/admin/notifications/read/');
      loadAllAdminData();
    } catch {
      // ignore
    }
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopyFeedback(`${label} copied!`);
    setTimeout(() => setCopyFeedback(''), 2500);
  };

  const pendingUsers = useMemo(() => {
    return usersList.filter((u) => u.approval_status === 'PENDING');
  }, [usersList]);

  // Only users with Employee role for tracking dropdowns
  const employeeOnlyList = useMemo(() => {
    return usersList.filter((u) => u.role === 'EMPLOYEE');
  }, [usersList]);

  // Department options from users list
  const departmentOptions = useMemo(() => {
    const set = new Set<string>();
    usersList.forEach(u => {
      if (u.department && u.department.trim()) set.add(u.department.trim());
    });
    return Array.from(set).sort();
  }, [usersList]);

  // Filtered live attendance
  const filteredAttendanceUsers = useMemo(() => {
    const employees = dashboardData?.users?.filter((u: any) => u.role === 'EMPLOYEE') || [];
    const q = attendanceSearch.trim().toLowerCase();
    return employees.filter((u: any) => {
      const matchesSearch = !q || 
        (u.name && u.name.toLowerCase().includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q)) ||
        (u.employee_id && u.employee_id.toLowerCase().includes(q)) ||
        (u.current_project_name && u.current_project_name.toLowerCase().includes(q)) ||
        (u.current_task_name && u.current_task_name.toLowerCase().includes(q));
      
      const matchesDept = !attendanceDeptFilter || u.department === attendanceDeptFilter;

      const matchesStatus = attendanceStatusFilter === 'ALL' ||
        (attendanceStatusFilter === 'WORKING' && u.status === 'Working') ||
        (attendanceStatusFilter === 'BREAK' && u.status === 'On Break') ||
        (attendanceStatusFilter === 'ENDED' && u.status === 'Ended') ||
        (attendanceStatusFilter === 'NOT_STARTED' && (!u.status || u.status === 'Not Started'));

      return matchesSearch && matchesDept && matchesStatus;
    });
  }, [dashboardData, attendanceSearch, attendanceDeptFilter, attendanceStatusFilter]);

  // Filtered Monthly Attendance Employees
  const filteredMonthlyEmployees = useMemo(() => {
    if (!adminMonthlyAttendanceData?.employees) return [];
    let list = adminMonthlyAttendanceData.employees;
    if (monthlySearch.trim()) {
      const q = monthlySearch.trim().toLowerCase();
      list = list.filter((e: any) =>
        (e.name && e.name.toLowerCase().includes(q)) ||
        (e.email && e.email.toLowerCase().includes(q)) ||
        (e.employee_id && e.employee_id.toLowerCase().includes(q)) ||
        (e.designation && e.designation.toLowerCase().includes(q))
      );
    }
    if (monthlyDeptFilter) {
      list = list.filter((e: any) => e.department === monthlyDeptFilter);
    }
    return list;
  }, [adminMonthlyAttendanceData, monthlySearch, monthlyDeptFilter]);

  // Filtered days in Employee Monthly Detail Modal
  const filteredEmployeeDetailDays = useMemo(() => {
    if (!selectedEmployeeMonthlyDetails?.days) return [];
    if (monthlyDetailTab === 'late') {
      return selectedEmployeeMonthlyDetails.days.filter((d: any) => d.is_late);
    }
    if (monthlyDetailTab === 'early') {
      return selectedEmployeeMonthlyDetails.days.filter((d: any) => d.is_early_going);
    }
    if (monthlyDetailTab === 'nine_hours') {
      return selectedEmployeeMonthlyDetails.days.filter((d: any) => d.completed_8_hours ?? d.completed_9_hours);
    }
    const hasAnyRecord = selectedEmployeeMonthlyDetails.days.some((d: any) => d.has_record);
    if (!hasAnyRecord) return selectedEmployeeMonthlyDetails.days;
    return selectedEmployeeMonthlyDetails.days.filter((d: any) => d.has_record);
  }, [selectedEmployeeMonthlyDetails, monthlyDetailTab]);

  // Filtered user roster
  const filteredUsersList = useMemo(() => {
    const q = userSearchQuery.trim().toLowerCase();
    if (!q) return usersList;
    return usersList.filter(u => 
      (u.name && u.name.toLowerCase().includes(q)) ||
      (u.email && u.email.toLowerCase().includes(q)) ||
      (u.department && u.department.toLowerCase().includes(q)) ||
      (u.employee_id && u.employee_id.toLowerCase().includes(q)) ||
      (u.username && u.username.toLowerCase().includes(q))
    );
  }, [usersList, userSearchQuery]);

  const handleApplyCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!correctionForm.reason.trim()) {
      setErrorMsg('A detailed reason is strictly mandatory for admin corrections.');
      return;
    }
    try {
      await api.post('/admin/corrections/', correctionForm);
      setShowCorrectionModal(false);
      setCorrectionForm({ event_id: '', new_event_type: 'START_WORK', new_timestamp: '', reason: '' });
      loadAllAdminData();
      alert('Correction successfully applied.');
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Correction failed.');
    }
  };

  const handleLogout = async () => {
    try {
      await api.post('/auth/logout/');
    } catch {}
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    navigate('/login');
  };

  const overview = dashboardData?.overview || {};

  const navItems = [
    { id: 'overview' as const, label: 'Overview', icon: LayoutDashboard },
    { id: 'attendance' as const, label: 'Live Attendance', icon: Clock },
    { id: 'tasks' as const, label: 'Daily Task Reports', icon: FolderKanban },
    { id: 'projects' as const, label: 'Project Progress', icon: FolderGit2 },
    { id: 'reports' as const, label: 'Reports & Exports', icon: FileSpreadsheet },
    { id: 'analytics' as const, label: 'Analytics Dashboard', icon: TrendingUp },
    { id: 'users' as const, label: 'User Management', icon: Users, badge: pendingUsers.length },
    { id: 'invitations' as const, label: 'Invitations', icon: KeyRound },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex font-sans relative overflow-x-hidden selection:bg-indigo-500 selection:text-white">
      {/* Ambient background glass glowing orbs */}
      <div className="fixed top-[-10%] right-[-5%] w-[45vw] h-[45vw] rounded-full bg-gradient-to-br from-indigo-200/35 to-teal-100/30 blur-3xl pointer-events-none z-0" />
      <div className="fixed bottom-[-10%] left-[-5%] w-[40vw] h-[40vw] rounded-full bg-gradient-to-tr from-sky-200/30 to-purple-100/25 blur-3xl pointer-events-none z-0" />

      {/* 1. DESKTOP VERTICAL SIDEBAR (~250px, fixed on left, scrolls independently on short screens) */}
      <aside
        className="hidden lg:flex flex-col fixed top-0 bottom-0 left-0 w-[250px] z-30 bg-white/85 backdrop-blur-md border-r border-slate-200/80 shadow-xs overflow-y-auto"
        aria-label="Admin Navigation Sidebar"
      >
        {/* Brand Header */}
        <div className="p-5 border-b border-slate-100 flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-600 to-teal-600 flex items-center justify-center text-white shadow-md ring-4 ring-indigo-50 shrink-0">
            <Shield size={20} className="text-white drop-shadow-sm" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-extrabold text-base text-slate-900 tracking-tight">Knowletive</span>
              <span className="clay-pill bg-indigo-50 text-indigo-700 border-indigo-200/80 text-[9px] font-bold uppercase tracking-wider py-0.2 px-1.5">
                Admin
              </span>
            </div>
            <p className="text-[11px] text-slate-400 font-medium truncate">Time & Attendance Hub</p>
          </div>
        </div>

        {/* Navigation Items (Stacked Vertically) */}
        <nav className="p-3.5 space-y-1.5 flex-1" aria-label="Admin Navigation Tabs">
          <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Workspace Modules
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(item.id)}
                className={`w-full px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-3 transition text-left focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 ${
                  isActive
                    ? 'bg-gradient-to-r from-indigo-600 to-teal-600 text-white shadow-sm border-transparent'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 border-transparent'
                }`}
              >
                <Icon size={17} className={`shrink-0 ${isActive ? 'text-white' : 'text-slate-500'}`} />
                <span className="truncate">{item.label}</span>
                {item.badge && item.badge > 0 ? (
                  <span
                    className={`ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                      isActive ? 'bg-white text-indigo-700' : 'bg-amber-500 text-white'
                    }`}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Sidebar Footer */}
        <div className="p-3.5 border-t border-slate-100/80 bg-slate-50/50 space-y-2">
          {/* User Profile Info */}
          <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-white border border-slate-200/60 shadow-2xs">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-teal-500 text-white font-bold text-xs flex items-center justify-center shrink-0">
              {currentUser?.name ? currentUser.name.charAt(0).toUpperCase() : 'A'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-slate-900 truncate">{currentUser.name || 'Admin'}</p>
              <p className="text-[10px] text-slate-400 truncate font-mono">{currentUser.email || 'admin@knowletive.com'}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              onClick={() => navigate('/timesheet')}
              className="clay-btn clay-btn-secondary text-xs flex-1 flex items-center justify-center gap-1.5 py-2 text-teal-800"
              title="Open Monthly Timesheet"
            >
              <Calendar size={14} className="text-teal-600" />
              <span>Timesheets</span>
            </button>

            <button
              onClick={handleLogout}
              className="clay-btn text-xs p-2 text-rose-700 hover:text-rose-900 hover:bg-rose-50 rounded-xl"
              title="Sign Out"
              aria-label="Sign Out"
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </aside>

      {/* 2. MOBILE / TABLET COLLAPSIBLE SIDEBAR DRAWER (Slide-over drawer with backdrop & close button) */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden animate-in fade-in duration-200" role="dialog" aria-modal="true">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />

          {/* Drawer Panel */}
          <aside
            className="fixed top-0 bottom-0 left-0 w-[270px] max-w-[85vw] bg-white z-50 shadow-2xl flex flex-col p-4 overflow-y-auto animate-in slide-in-from-left duration-200"
            aria-label="Mobile Navigation Menu"
          >
            {/* Header with Close */}
            <div className="flex items-center justify-between pb-3.5 mb-2 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-teal-600 flex items-center justify-center text-white shadow-xs">
                  <Shield size={18} />
                </div>
                <div>
                  <span className="font-extrabold text-sm text-slate-900 block leading-tight">Knowletive</span>
                  <span className="text-[10px] text-indigo-600 font-bold uppercase tracking-wider">Admin Console</span>
                </div>
              </div>
              <button
                onClick={() => setSidebarOpen(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50"
                aria-label="Close navigation menu"
              >
                <X size={18} />
              </button>
            </div>

            {/* Navigation Items */}
            <nav className="space-y-1.5 flex-1 py-2" aria-label="Mobile Navigation Tabs">
              <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Workspace Modules
              </div>
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      setActiveTab(item.id);
                      setSidebarOpen(false);
                    }}
                    className={`w-full px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-3 transition text-left focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 ${
                      isActive
                        ? 'bg-gradient-to-r from-indigo-600 to-teal-600 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Icon size={17} className={`shrink-0 ${isActive ? 'text-white' : 'text-slate-500'}`} />
                    <span className="truncate">{item.label}</span>
                    {item.badge && item.badge > 0 ? (
                      <span
                        className={`ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                          isActive ? 'bg-white text-indigo-700' : 'bg-amber-500 text-white'
                        }`}
                      >
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>

            {/* Mobile Drawer Footer */}
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <button
                onClick={() => {
                  navigate('/timesheet');
                  setSidebarOpen(false);
                }}
                className="clay-btn clay-btn-secondary text-xs w-full flex items-center justify-center gap-2 py-2 text-teal-800"
              >
                <Calendar size={15} className="text-teal-600" />
                <span>Monthly Timesheets</span>
              </button>
              <button
                onClick={handleLogout}
                className="clay-btn text-xs w-full flex items-center justify-center gap-2 py-2 text-rose-700 hover:bg-rose-50"
              >
                <LogOut size={15} />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* 3. MAIN CONTENT CONTAINER (Adjusted left offset lg:pl-[250px] to prevent overlap or horizontal scroll) */}
      <div className="lg:pl-[250px] flex-1 flex flex-col min-w-0 transition-all duration-200">
        {/* Top Header Bar */}
        <header className="glass-nav sticky top-0 z-20 px-4 sm:px-6 lg:px-8 py-3.5 transition-all">
          <div className="flex items-center justify-between relative z-10">
            {/* Left: Mobile Hamburger & Current Page Breadcrumb */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden p-2 rounded-xl clay-card-flat text-slate-700 hover:text-slate-900 transition flex items-center gap-1.5 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 shrink-0"
                aria-label="Open navigation menu"
              >
                <Menu size={20} />
              </button>

              <div className="min-w-0 flex items-center gap-2">
                <div className="lg:hidden w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-teal-600 flex items-center justify-center text-white shadow-xs shrink-0">
                  <Shield size={16} />
                </div>
                <div className="truncate">
                  <span className="hidden sm:inline text-xs font-semibold text-slate-400">Admin Console / </span>
                  <span className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
                    {navItems.find((n) => n.id === activeTab)?.label || 'Dashboard'}
                  </span>
                </div>
              </div>
            </div>

            {/* Right: Quick Actions, Notifications, Timesheets, Profile */}
            <div className="flex items-center gap-2.5 sm:gap-3.5 shrink-0">
              {/* User Profile Chip (Desktop) */}
              <div className="hidden xl:flex items-center gap-2.5 px-3.5 py-1.5 rounded-2xl clay-card-flat">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-teal-500 text-white font-bold text-xs flex items-center justify-center shadow-xs">
                  {currentUser?.name ? currentUser.name.charAt(0).toUpperCase() : 'A'}
                </div>
                <div className="text-left">
                  <p className="text-xs font-bold text-slate-900 leading-tight">{currentUser.name || 'Admin'}</p>
                  <p className="text-[11px] text-slate-500 leading-tight font-mono">{currentUser.email || 'admin@knowletive.com'}</p>
                </div>
              </div>

              {/* Notifications Dropdown */}
              <div className="relative">
                <button
                  onClick={() => {
                    setShowNotifDropdown(!showNotifDropdown);
                    if (unreadNotifCount > 0) handleMarkNotificationsRead();
                  }}
                  className="relative p-2.5 rounded-2xl clay-card-flat hover:text-slate-900 transition focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50"
                  title="Admin Notifications"
                  aria-label="Admin Notifications"
                >
                  <Bell size={18} />
                  {unreadNotifCount > 0 && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center ring-2 ring-white animate-pulse">
                      {unreadNotifCount}
                    </span>
                  )}
                </button>

                {showNotifDropdown && (
                  <div className="absolute right-0 mt-3 w-80 sm:w-96 clay-card shadow-2xl p-4 z-50 text-xs animate-in fade-in slide-in-from-top-2">
                    <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-slate-100">
                      <span className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
                        <Bell size={15} className="text-indigo-600" />
                        Notifications
                      </span>
                      {notificationsList.length > 0 && (
                        <button
                          onClick={handleMarkNotificationsRead}
                          className="text-[11px] text-indigo-600 hover:underline font-bold"
                        >
                          Mark all read
                        </button>
                      )}
                    </div>
                    <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                      {notificationsList.length === 0 ? (
                        <p className="text-slate-400 py-6 text-center italic">No new notifications</p>
                      ) : (
                        notificationsList.map((n) => (
                          <div
                            key={n.id}
                            className={`p-3 rounded-xl border transition ${
                              n.is_read
                                ? 'bg-slate-50/70 border-slate-200/60 text-slate-600'
                                : 'bg-indigo-50/70 border-indigo-200 text-slate-900 shadow-2xs'
                            }`}
                          >
                            <p className="font-bold text-slate-900 text-xs">{n.title}</p>
                            <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">{n.message}</p>
                            <p className="text-[10px] text-slate-400 mt-1.5 font-mono">{n.created_at?.slice(0, 16).replace('T', ' ')}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Timesheet Quick Link */}
              <button
                onClick={() => navigate('/timesheet')}
                className="hidden sm:flex clay-btn clay-btn-secondary text-xs items-center gap-1.5 text-teal-800"
              >
                <Calendar size={15} className="text-teal-600" />
                <span>Timesheets</span>
              </button>

              {/* Logout */}
              <button
                onClick={handleLogout}
                className="clay-btn text-xs flex items-center gap-1.5 text-rose-700 hover:text-rose-900"
                title="Sign Out"
              >
                <LogOut size={15} />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </div>
        </header>

        {/* Main Body */}
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6 relative z-10">
        {/* Copy Feedback Toast */}
        {copyFeedback && (
          <div className="p-3.5 clay-card bg-emerald-50/90 border-emerald-200 flex items-center gap-2.5 text-emerald-900 text-xs shadow-xs animate-in fade-in slide-in-from-top-2">
            <CheckCircle size={16} className="text-emerald-600 shrink-0" />
            <span className="font-bold">{copyFeedback}</span>
          </div>
        )}

        {/* Error Alert */}
        {errorMsg && (
          <div className="p-4 clay-card bg-rose-50/90 border-rose-200 flex items-center justify-between gap-3 text-rose-900 text-sm shadow-xs animate-in fade-in">
            <div className="flex items-center gap-3">
              <AlertTriangle size={18} className="shrink-0 text-rose-600" />
              <span className="font-semibold text-xs sm:text-sm">{errorMsg}</span>
            </div>
            <button 
              onClick={() => setErrorMsg('')} 
              className="text-xs text-rose-700 hover:text-rose-900 font-bold underline shrink-0 px-2 py-1"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Success Alert */}
        {successMsg && (
          <div className="p-4 clay-card bg-emerald-50/90 border-emerald-200 flex items-center justify-between gap-3 text-emerald-900 text-sm shadow-xs animate-in fade-in">
            <div className="flex items-center gap-3">
              <CheckCircle size={18} className="shrink-0 text-emerald-600" />
              <span className="font-semibold text-xs sm:text-sm">{successMsg}</span>
            </div>
            <button 
              onClick={() => setSuccessMsg('')} 
              className="text-xs text-emerald-700 hover:text-emerald-900 font-bold underline shrink-0 px-2 py-1"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* TAB 0: TEAM OVERVIEW DASHBOARD (PRIMARY ADMIN OVERVIEW) */}
        {activeTab === 'overview' && (
          <AdminTeamOverview />
        )}

        {/* Top KPI Cards - Modern Stat Badges for Live Attendance */}
        {activeTab === 'attendance' && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
            {/* Total Employees */}
            <div className="clay-card p-4 sm:p-5 hover:border-indigo-200 transition group">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] uppercase font-bold text-slate-500 tracking-wider">Total Staff</span>
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shadow-2xs group-hover:scale-105 transition">
                  <Users size={17} />
                </div>
              </div>
              <p className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">{overview.total_employees ?? '--'}</p>
              <p className="text-[11px] text-slate-500 mt-1 font-medium">Registered workforce</p>
            </div>

            {/* Active / Working Now */}
            <div className="clay-card p-4 sm:p-5 hover:border-emerald-300 transition group">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-[11px] uppercase font-bold text-emerald-700 tracking-wider">Working Now</span>
                </div>
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-2xs group-hover:scale-105 transition">
                  <Clock size={17} />
                </div>
              </div>
              <p className="text-2xl sm:text-3xl font-black text-emerald-700 tracking-tight">{overview.active_now ?? '--'}</p>
              <p className="text-[11px] text-emerald-600 mt-1 font-medium">Currently clocked-in</p>
            </div>

            {/* Late Starts Today */}
            <div className="clay-card p-4 sm:p-5 hover:border-amber-300 transition group">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] uppercase font-bold text-amber-700 tracking-wider">Late Today</span>
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shadow-2xs group-hover:scale-105 transition">
                  <AlertTriangle size={17} />
                </div>
              </div>
              <p className="text-2xl sm:text-3xl font-black text-amber-600 tracking-tight">{overview.late_today ?? '0'}</p>
              <p className="text-[11px] text-amber-600/90 mt-1 font-medium">Started past schedule</p>
            </div>

            {/* Missing Clock-Outs */}
            <div className="clay-card p-4 sm:p-5 hover:border-rose-300 transition group">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] uppercase font-bold text-rose-700 tracking-wider">Missing Clock-Out</span>
                <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shadow-2xs group-hover:scale-105 transition">
                  <Clock size={17} />
                </div>
              </div>
              <p className="text-2xl sm:text-3xl font-black text-rose-600 tracking-tight">{overview.missing_clockouts ?? '0'}</p>
              <p className="text-[11px] text-rose-600/90 mt-1 font-medium">Requires correction</p>
            </div>
          </div>
        )}

        {/* TAB 1: ATTENDANCE (LIVE & MONTHLY) */}
        {activeTab === 'attendance' && (
          selectedDetailEmployee ? (
            <EmployeeAttendanceDetailView
              employee={selectedDetailEmployee}
              year={adminAttendanceYear}
              month={adminAttendanceMonth}
              onBack={() => setSelectedDetailEmployee(null)}
              onMonthChange={(y, m) => {
                setAdminAttendanceYear(y);
                setAdminAttendanceMonth(m);
                loadAdminMonthlyAttendance(y, m);
              }}
            />
          ) : (
          <div className="space-y-6 animate-in fade-in duration-200">
            {/* Sub-module View Switcher: Live Today vs. Monthly Attendance */}
            <div className="flex items-center gap-2 border-b border-slate-200/80 pb-3 flex-wrap">
              <button
                onClick={() => setAttendanceSubView('live')}
                className={`clay-pill px-4 py-2 text-xs font-bold flex items-center gap-2 transition ${
                  attendanceSubView === 'live'
                    ? 'bg-gradient-to-r from-indigo-600 to-teal-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                }`}
              >
                <Activity size={15} />
                <span>Live Today</span>
              </button>

              <button
                onClick={() => {
                  setAttendanceSubView('monthly');
                  if (!adminMonthlyAttendanceData) {
                    loadAdminMonthlyAttendance();
                  }
                }}
                className={`clay-pill px-4 py-2 text-xs font-bold flex items-center gap-2 transition ${
                  attendanceSubView === 'monthly'
                    ? 'bg-gradient-to-r from-indigo-600 to-teal-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                }`}
              >
                <Calendar size={15} />
                <span>Monthly Attendance</span>
              </button>
            </div>

            {attendanceSubView === 'live' && (
              <div className="clay-card p-5 sm:p-7 space-y-6">
                {/* Tab Header with Title & Action */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 tracking-tight">Today's Employee Attendance</h3>
                <p className="text-xs text-slate-500 font-medium mt-0.5">Real-time work sessions, shift progress, and clock events for staff</p>
              </div>
              <div className="flex items-center gap-2 self-start sm:self-auto">
                <button
                  onClick={() => setShowCorrectionModal(true)}
                  className="clay-btn clay-btn-secondary text-xs flex items-center gap-2 text-indigo-700"
                >
                  <Edit2 size={14} />
                  <span>Time Correction</span>
                </button>
                <button
                  onClick={loadAllAdminData}
                  disabled={loading}
                  className="clay-btn p-2 text-slate-700"
                  title="Refresh attendance"
                >
                  <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                </button>
              </div>
            </div>

            {/* Attendance Filter Strip */}
            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3 pt-1 pb-1">
              <div className="relative flex-1 min-w-[240px]">
                <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search by name, email, or employee ID..."
                  value={attendanceSearch}
                  onChange={(e) => setAttendanceSearch(e.target.value)}
                  className="clay-input has-icon-left w-full pl-11 pr-3.5 text-sm min-h-[44px]"
                />
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <select
                  value={attendanceDeptFilter}
                  onChange={(e) => setAttendanceDeptFilter(e.target.value)}
                  className="clay-input text-sm w-full sm:w-auto min-w-[160px]"
                >
                  <option value="">All Departments</option>
                  {departmentOptions.map(dept => (
                    <option key={dept} value={dept}>{dept}</option>
                  ))}
                </select>

                <select
                  value={attendanceStatusFilter}
                  onChange={(e) => setAttendanceStatusFilter(e.target.value)}
                  className="clay-input text-sm w-full sm:w-auto min-w-[150px]"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="WORKING">Working</option>
                  <option value="BREAK">On Break</option>
                  <option value="ENDED">Ended</option>
                  <option value="NOT_STARTED">Not Started</option>
                </select>

                {(attendanceSearch || attendanceDeptFilter || attendanceStatusFilter !== 'ALL') && (
                  <button
                    onClick={() => {
                      setAttendanceSearch('');
                      setAttendanceDeptFilter('');
                      setAttendanceStatusFilter('ALL');
                    }}
                    className="clay-btn clay-btn-icon text-slate-400 hover:text-slate-700"
                    title="Clear filters"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>

            {/* Attendance Table */}
            <div className="clay-card-flat overflow-x-auto">
              <table className="w-full text-left text-sm min-w-[1020px]">
                <thead>
                  <tr className="border-b border-slate-200/80 text-slate-600 text-[11px] uppercase tracking-wider bg-slate-50/90 font-bold">
                    <th className="py-3.5 px-4">Emp ID</th>
                    <th className="py-3.5 px-4">Employee</th>
                    <th className="py-3.5 px-4">Shift Slot</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4">Current Project</th>
                    <th className="py-3.5 px-4">Clock-In (IST)</th>
                    <th className="py-3.5 px-4">Clock-Out (IST)</th>
                    <th className="py-3.5 px-4 text-right">Work Time</th>
                    <th className="py-3.5 px-4 text-right">Break Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading && (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-500">
                        <RefreshCw size={24} className="mx-auto mb-2 text-indigo-600 animate-spin" />
                        <p className="font-semibold text-xs text-slate-700">Loading live attendance records...</p>
                      </td>
                    </tr>
                  )}
                  {!loading && filteredAttendanceUsers.map((u: any) => (
                    <tr key={u.id} className="hover:bg-indigo-50/20 transition text-xs">
                      <td className="py-3.5 px-4">
                        <span className="clay-pill font-mono text-xs font-bold text-indigo-700 bg-indigo-50/90 px-2 py-0.5 border-indigo-200/80">
                          {u.employee_id || '-'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-bold text-slate-900 text-xs sm:text-sm">{u.name}</p>
                        <p className="text-[11px] text-slate-500 font-mono">{u.email}</p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600 font-medium">
                        <div className="flex flex-col">
                          <span className="font-mono text-xs font-semibold text-slate-700">
                            {formatShiftSlot(u.slot_in_time, u.slot_out_time)}
                          </span>
                          <span className="text-[10px] text-slate-400">{u.department || 'General'}</span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`clay-pill px-2.5 py-0.5 text-[11px] font-bold flex items-center gap-1.5 ${
                            u.status === 'Working' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                            u.status === 'On Break' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                            u.status === 'Ended' ? 'bg-slate-100 text-slate-700 border-slate-200' :
                            'bg-slate-100 text-slate-600'
                          }`}>
                            {u.status === 'Working' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />}
                            {u.status === 'On Break' && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />}
                            {u.status || 'Not Started'}
                          </span>
                          {u.is_late_start && (
                            <span className="clay-pill px-2 py-0.5 text-[10px] font-bold bg-amber-100 text-amber-800 border-amber-200">
                              {u.late_minutes != null ? `Late (${u.late_minutes}m)` : 'Late Start'}
                            </span>
                          )}
                          {u.is_early_going && (
                            <span className="clay-pill px-2 py-0.5 text-[10px] font-bold bg-purple-100 text-purple-800 border-purple-200">
                              {u.early_going_minutes != null ? `Early (${u.early_going_minutes}m)` : 'Early Finish'}
                            </span>
                          )}
                          {u.is_missing_clockout && (
                            <span className="clay-pill px-2 py-0.5 text-[10px] font-bold bg-rose-100 text-rose-800 border-rose-200">
                              Missing Out
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 max-w-[220px]">
                        {(!u.status || u.status === 'Not Started') ? (
                          <span className="text-slate-400 font-mono">-</span>
                        ) : u.status === 'Ended' ? (
                          u.current_project_name ? (
                            <div className="flex flex-col gap-0.5 min-w-0">
                              <span
                                className="clay-pill px-2.5 py-0.5 text-[11px] font-semibold bg-slate-100 text-slate-700 border-slate-200 max-w-[200px] truncate inline-block"
                                title={u.current_task_name ? `${u.current_project_name} — ${u.current_task_name}` : u.current_project_name}
                              >
                                {u.current_project_name}
                              </span>
                            </div>
                          ) : (
                            <span className="text-slate-400 font-mono">-</span>
                          )
                        ) : u.status === 'On Break' ? (
                          u.current_project_name ? (
                            <div className="flex flex-col gap-1 min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={`clay-pill px-2.5 py-0.5 text-[11px] font-bold max-w-[165px] truncate inline-block ${
                                    u.current_project_name === 'Unassigned'
                                      ? 'bg-slate-100 text-slate-600 border-slate-200'
                                      : 'bg-amber-50 text-amber-800 border-amber-200/90'
                                  }`}
                                  title={u.current_task_name ? `${u.current_project_name} (On Break) — ${u.current_task_name}` : `${u.current_project_name} (On Break)`}
                                >
                                  {u.current_project_name}
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-100/90 text-amber-800 border border-amber-200/80 shrink-0">
                                  On Break
                                </span>
                              </div>
                              {u.current_task_name && (
                                <span className="text-[10px] text-slate-400 truncate max-w-[200px]" title={u.current_task_name}>
                                  {u.current_task_name}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="clay-pill px-2.5 py-0.5 text-[11px] font-medium bg-slate-100 text-slate-500 border-slate-200/80">
                              No Active Project
                            </span>
                          )
                        ) : u.current_project_name ? (
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <span
                              className={`clay-pill px-2.5 py-0.5 text-[11px] font-bold max-w-[200px] truncate inline-block ${
                                u.current_project_name === 'Unassigned'
                                  ? 'bg-slate-100 text-slate-700 border-slate-200'
                                  : 'bg-indigo-50 text-indigo-700 border-indigo-200/80'
                              }`}
                              title={u.current_task_name ? `${u.current_project_name} — ${u.current_task_name}` : u.current_project_name}
                            >
                              {u.current_project_name}
                            </span>
                            {u.current_task_name && (
                              <span className="text-[10px] text-slate-500 truncate max-w-[200px]" title={u.current_task_name}>
                                {u.current_task_name}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="clay-pill px-2.5 py-0.5 text-[11px] font-medium bg-slate-100 text-slate-500 border-slate-200/80">
                            No Active Project
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700 font-medium">
                        {u.start_time ? new Date(u.start_time).toLocaleTimeString() : '--:--'}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700 font-medium">
                        {u.end_time ? new Date(u.end_time).toLocaleTimeString() : '--:--'}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-emerald-700 text-right font-bold">
                        {formatHumanReadableDuration(u.total_work_seconds || 0)}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-amber-700 text-right font-bold">
                        {formatHumanReadableDuration(u.total_break_seconds || 0)}
                      </td>
                    </tr>
                  ))}
                  {!loading && filteredAttendanceUsers.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        <Users size={32} className="mx-auto mb-2 text-slate-300" />
                        <p className="font-bold text-slate-700 text-sm">No employee attendance matches your search.</p>
                        <p className="text-xs text-slate-400 mt-1">Try clearing your filters or check back later.</p>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* SUB-VIEW 2: MONTHLY ATTENDANCE */}
        {attendanceSubView === 'monthly' && (
          <div className="clay-card p-5 sm:p-7 space-y-6">
            {/* Monthly Attendance Header with Month/Year Navigation */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 tracking-tight">Monthly Attendance Summary</h3>
                <p className="text-xs text-slate-500 font-medium mt-0.5">
                  Review employee late arrivals (after assigned shift grace) and completed 8-hour work days
                </p>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
                {/* Month / Year Selector */}
                <div className="flex items-center bg-slate-100/80 rounded-lg p-1 border border-slate-200 shadow-inner">
                  <button
                    onClick={handlePrevAdminMonth}
                    disabled={loadingAdminMonthlyAttendance}
                    className="clay-btn p-1.5 text-slate-600 hover:text-slate-900 disabled:opacity-50"
                    title="Previous Month"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span className="px-3 text-xs font-bold text-slate-800 min-w-[130px] text-center">
                    {adminMonthlyAttendanceData?.month_name || `${new Date(adminAttendanceYear, adminAttendanceMonth - 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })}`}
                  </span>
                  <button
                    onClick={handleNextAdminMonth}
                    disabled={loadingAdminMonthlyAttendance}
                    className="clay-btn p-1.5 text-slate-600 hover:text-slate-900 disabled:opacity-50"
                    title="Next Month"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>

                <button
                  onClick={() => loadAdminMonthlyAttendance()}
                  disabled={loadingAdminMonthlyAttendance}
                  className="clay-btn p-2 text-slate-700"
                  title="Refresh monthly attendance"
                >
                  <RefreshCw size={15} className={loadingAdminMonthlyAttendance ? 'animate-spin' : ''} />
                </button>
              </div>
            </div>

            {/* Filters */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={17} />
                <input
                  type="text"
                  placeholder="Search by name, employee ID, role..."
                  value={monthlySearch}
                  onChange={(e) => setMonthlySearch(e.target.value)}
                  className="clay-input has-icon-left w-full pl-11 pr-3.5 text-sm min-h-[44px]"
                />
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <select
                  value={monthlyDeptFilter}
                  onChange={(e) => setMonthlyDeptFilter(e.target.value)}
                  className="clay-input text-sm w-full sm:w-auto min-w-[160px]"
                >
                  <option value="">All Departments</option>
                  {departmentOptions.map(dept => (
                    <option key={dept} value={dept}>{dept}</option>
                  ))}
                </select>

                {(monthlySearch || monthlyDeptFilter) && (
                  <button
                    onClick={() => {
                      setMonthlySearch('');
                      setMonthlyDeptFilter('');
                    }}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800 underline px-1"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            </div>

            {/* Monthly Table */}
            <div className="clay-table-container overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/50">
                    <th className="py-3 px-4 font-bold text-slate-600 uppercase tracking-wider">Employee ID</th>
                    <th className="py-3 px-4 font-bold text-slate-600 uppercase tracking-wider">Employee Name & Shift</th>
                    <th className="py-3 px-4 font-bold text-slate-600 uppercase tracking-wider text-center">
                      Late Arrivals
                      <span className="block text-[10px] font-normal text-slate-400 lowercase">per assigned slot</span>
                    </th>
                    <th className="py-3 px-4 font-bold text-slate-600 uppercase tracking-wider text-center">
                      Early Goings
                      <span className="block text-[10px] font-normal text-slate-400 lowercase">left before slot end</span>
                    </th>
                    <th className="py-3 px-4 font-bold text-slate-600 uppercase tracking-wider text-center">
                      Days Completed 8 Hours
                      <span className="block text-[10px] font-normal text-slate-400 lowercase">&ge; 8h work (excl. breaks)</span>
                    </th>
                    <th className="py-3 px-4 font-bold text-slate-600 uppercase tracking-wider text-right">View Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMonthlyEmployees.map((emp: any) => (
                    <tr
                      key={emp.user_id ?? emp.id}
                      onClick={() => setSelectedDetailEmployee(emp)}
                      className="hover:bg-indigo-50/30 transition-colors cursor-pointer group"
                    >
                      <td className="py-3.5 px-4 font-mono font-semibold text-slate-700">
                        {emp.employee_id}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-900 group-hover:text-indigo-600 transition-colors">
                            {emp.employee_name || emp.name}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {emp.department} • {emp.designation}
                          </span>
                          <span className="text-[10px] text-indigo-600 font-mono font-medium">
                            Slot: {emp.shift_display || formatShiftSlot(emp.slot_in_time, emp.slot_out_time)}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenEmployeeMonthlyDetails(emp, 'late');
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold transition ${
                            emp.late_arrivals_count > 0
                              ? 'bg-amber-50 text-amber-800 border border-amber-200/80 hover:bg-amber-100'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          <Clock size={12} className={emp.late_arrivals_count > 0 ? 'text-amber-600' : 'text-slate-400'} />
                          <span>{emp.late_arrivals_count} {emp.late_arrivals_count === 1 ? 'day' : 'days'}</span>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenEmployeeMonthlyDetails(emp, 'early');
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold transition ${
                            (emp.early_goings_count || 0) > 0
                              ? 'bg-purple-50 text-purple-800 border border-purple-200/80 hover:bg-purple-100'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          <Clock size={12} className={(emp.early_goings_count || 0) > 0 ? 'text-purple-600' : 'text-slate-400'} />
                          <span>{emp.early_goings_count || 0} {(emp.early_goings_count || 0) === 1 ? 'day' : 'days'}</span>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenEmployeeMonthlyDetails(emp, 'nine_hours');
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold transition ${
                            emp.completed_9_hours_count > 0
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80 hover:bg-emerald-100'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          <CheckCircle2 size={12} className={emp.completed_9_hours_count > 0 ? 'text-emerald-600' : 'text-slate-400'} />
                          <span>{emp.completed_9_hours_count} {emp.completed_9_hours_count === 1 ? 'day' : 'days'}</span>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDetailEmployee(emp);
                          }}
                          className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600 hover:text-indigo-800 transition cursor-pointer"
                        >
                          <span>View Details</span>
                          <ChevronRight size={14} className="group-hover:translate-x-0.5 transition-transform" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!loadingAdminMonthlyAttendance && filteredMonthlyEmployees.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-400">
                        <Users size={32} className="mx-auto mb-2 text-slate-300" />
                        <p className="font-bold text-slate-700 text-sm">No employee monthly attendance found.</p>
                        <p className="text-xs text-slate-400 mt-1">Try adjusting your search query or department filter.</p>
                      </td>
                    </tr>
                  )}
                  {loadingAdminMonthlyAttendance && (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-slate-400">
                        <RefreshCw size={24} className="mx-auto mb-2 text-indigo-500 animate-spin" />
                        <p className="text-xs text-slate-500 font-medium">Loading monthly attendance summary...</p>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Helper info bar */}
            <div className="bg-slate-50 border border-slate-200/70 rounded-lg p-3 text-[11px] text-slate-500 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle size={14} className="text-indigo-500 flex-shrink-0" />
                <span>
                  Late threshold uses each employee's assigned <strong>Shift In-Time + Grace Period</strong> (default 10:00 AM IST + 5m grace = 10:05 AM IST).
                </span>
              </div>
              <div className="text-slate-400">
                8-hour completion counts valid work time (&ge; 8h), excluding breaks and post-sign-out duration.
              </div>
            </div>
          </div>
        )}
      </div>
      )
    )}

        {/* TAB: PROJECT & TASK PROGRESS */}
        {activeTab === 'projects' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            <AdminProjectProgress employees={employeeOnlyList} />
          </div>
        )}

        {/* TAB 2: DAILY TIME-WISE TASK REPORTS (EMPLOYEES ONLY) */}
        {activeTab === 'tasks' && (
          <div className="space-y-6">
            {/* Sub-module View Switcher: Daily Summary vs. Hourly Task Report */}
            <div className="flex items-center gap-2 border-b border-slate-200/80 pb-3 flex-wrap">
              <button
                onClick={() => setTaskModuleView('summary')}
                className={`clay-pill px-4 py-2 text-xs font-bold flex items-center gap-2 transition ${
                  taskModuleView === 'summary'
                    ? 'bg-gradient-to-r from-indigo-600 to-teal-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                }`}
              >
                <FolderKanban size={15} />
                <span>Daily Summary & Task Logs</span>
              </button>

              <button
                onClick={() => setTaskModuleView('hourly')}
                className={`clay-pill px-4 py-2 text-xs font-bold flex items-center gap-2 transition ${
                  taskModuleView === 'hourly'
                    ? 'bg-gradient-to-r from-indigo-600 to-teal-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                }`}
              >
                <Clock size={15} />
                <span>Hourly Employee Task Report</span>
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-indigo-100 text-indigo-700">
                  New
                </span>
              </button>
            </div>

            <MonthlyHourlyExportBar
              employees={employeeOnlyList}
              defaultEmployeeId={taskFilterEmpId}
              defaultProject={taskFilterProject}
            />

            {taskModuleView === 'hourly' ? (
              <HourlyEmployeeTaskReport
                employees={employeeOnlyList}
                initialDate={taskReportDate}
                initialEmpId={taskFilterEmpId}
                initialProject={taskFilterProject}
              />
            ) : (
            <div className="clay-card p-5 sm:p-7 space-y-6">
              {/* Header with Title & Export Actions */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 tracking-tight">Daily Employee Task Reports</h3>
                  <p className="text-xs text-slate-500 font-medium mt-0.5">Track recorded work sessions, project activities, and duration logs</p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => setTaskModuleView('hourly')}
                    className="clay-btn clay-btn-secondary text-xs flex items-center gap-1.5"
                    title="Switch to hourly interval breakdown"
                  >
                    <Clock size={14} className="text-indigo-600" />
                    <span>Hourly Report →</span>
                  </button>
                  <button
                    onClick={() => handleExportTasks('csv')}
                    className="clay-btn clay-btn-secondary text-xs flex items-center gap-1.5"
                  >
                    <Download size={14} />
                    <span>Export CSV</span>
                  </button>
                  <button
                    onClick={() => handleExportTasks('xlsx')}
                    className="clay-btn clay-btn-success text-xs flex items-center gap-1.5"
                  >
                    <Download size={14} />
                    <span>Export Excel (.xlsx)</span>
                  </button>
                </div>
              </div>

              {/* Filters Bar: Date, Employee, Project */}
              <div className="clay-inset-well p-4 rounded-2xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">Date (IST)</label>
                  <input
                    type="date"
                    value={taskReportDate}
                    onChange={(e) => setTaskReportDate(e.target.value)}
                    className="clay-input w-full text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">Filter Employee</label>
                  <select
                    value={taskFilterEmpId}
                    onChange={(e) => setTaskFilterEmpId(e.target.value)}
                    className="clay-input w-full text-sm"
                  >
                    <option value="">All Employees</option>
                    {employeeOnlyList.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} {u.employee_id ? `[${u.employee_id}]` : `(${u.email})`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">Filter Project</label>
                  <div className="relative">
                    <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="e.g. Website Redesign"
                      value={taskFilterProject}
                      onChange={(e) => setTaskFilterProject(e.target.value)}
                      className="clay-input has-icons-both w-full pl-11 pr-10 text-sm min-h-[44px]"
                    />
                    {taskFilterProject && (
                      <button
                        onClick={() => setTaskFilterProject('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600 p-1"
                        title="Clear project filter"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-end">
                  <button
                    onClick={() => loadTaskReport()}
                    disabled={loadingTaskReport}
                    className="clay-btn clay-btn-secondary w-full text-sm flex items-center justify-center gap-2 font-bold"
                  >
                    <RefreshCw size={16} className={loadingTaskReport ? 'animate-spin' : ''} />
                    <span>{loadingTaskReport ? 'Loading...' : 'Refresh Report'}</span>
                  </button>
                </div>
              </div>

              {/* Attractive Analytics Dashboard with Charts & Real-Time Analysis */}
              <DailyTaskAnalyticsDashboard
                data={taskReportData}
                filterDate={taskReportDate}
                filterEmpId={taskFilterEmpId}
                filterProject={taskFilterProject}
                onClearFilters={() => {
                  setTaskFilterEmpId('');
                  setTaskFilterProject('');
                  setDailyTaskCardFilter(null);
                }}
                onSetToday={() => {
                  setTaskReportDate(getTodayIsoDate());
                }}
                isLoading={loadingTaskReport}
                cardFilter={dailyTaskCardFilter}
                onSelectCardFilter={setDailyTaskCardFilter}
              />

              {/* Detailed Tables & Aggregates (rendered when records exist) */}
              {taskReportData.tasks?.length > 0 && (
                <>
                  {/* Grouped Aggregates */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {/* 1. Time per Employee */}
                    <div className="clay-card-flat p-4 sm:p-5">
                      <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-3 flex items-center gap-2">
                        <Users size={15} className="text-indigo-600" />
                        <span>Total Time per Employee</span>
                      </h4>
                      {taskReportData.by_employee?.length === 0 ? (
                        <p className="text-xs text-slate-400 italic py-2">No employee task activity found.</p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-slate-200/80 text-slate-500 uppercase font-bold text-[11px]">
                                <th className="pb-2">Emp ID</th>
                                <th className="pb-2">Employee</th>
                                <th className="pb-2">Dept</th>
                                <th className="pb-2 text-center">Tasks</th>
                                <th className="pb-2 text-right">Total Duration</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {taskReportData.by_employee?.map((be: any, idx: number) => (
                                <tr key={idx} className="hover:bg-indigo-50/20 transition">
                                  <td className="py-2.5 font-mono text-xs font-bold text-indigo-700">{be.employee_id || '-'}</td>
                                  <td className="py-2.5 font-bold text-slate-900">{be.employee_name}</td>
                                  <td className="py-2.5 text-slate-500">{be.department || '-'}</td>
                                  <td className="py-2.5 text-center text-slate-700 font-mono font-bold">{be.tasks_count}</td>
                                  <td className="py-2.5 text-right font-mono font-bold text-indigo-600">
                                    {formatHumanReadableDuration(be.total_seconds || Math.round(be.total_hours * 3600))}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* 2. Grouped by Project & Employee */}
                    <div className="clay-card-flat p-4 sm:p-5">
                      <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-3 flex items-center gap-2">
                        <FolderKanban size={15} className="text-teal-600" />
                        <span>Total Time Grouped by Project & Employee</span>
                      </h4>
                      {taskReportData.by_project_and_employee?.length === 0 ? (
                        <p className="text-xs text-slate-400 italic py-2">No project task activity found.</p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-slate-200/80 text-slate-500 uppercase font-bold text-[11px]">
                                <th className="pb-2">Project</th>
                                <th className="pb-2">Employee</th>
                                <th className="pb-2 text-center">Tasks</th>
                                <th className="pb-2 text-right">Total Duration</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {taskReportData.by_project_and_employee?.map((pe: any, idx: number) => (
                                <tr key={idx} className="hover:bg-indigo-50/20 transition">
                                  <td className="py-2.5 font-semibold text-slate-900">
                                    <span className="clay-pill px-2 py-0.5 text-[11px] font-bold bg-teal-50 text-teal-700 border-teal-200">
                                      {pe.project_name}
                                    </span>
                                  </td>
                                  <td className="py-2.5 text-slate-700 font-medium">{pe.employee_name}</td>
                                  <td className="py-2.5 text-center text-slate-700 font-mono font-bold">{pe.tasks_count}</td>
                                  <td className="py-2.5 text-right font-mono font-bold text-emerald-600">
                                    {pe.duration_formatted}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Detailed Employee Task Log Table */}
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
                        <ListTodo size={15} className="text-indigo-600" />
                        <span>Detailed Employee Task Log</span>
                      </h4>

                      {dailyTaskCardFilter && (
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-600">
                            Filtering by <strong className="text-indigo-700 capitalize">{dailyTaskCardFilter.replace('_', ' ')}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => setDailyTaskCardFilter(null)}
                            className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 underline"
                          >
                            Reset Filter
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="clay-card-flat overflow-hidden">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-200/80 text-slate-600 text-[11px] uppercase tracking-wider bg-slate-50/90 font-bold">
                            <th className="py-3 px-3.5">Sr.</th>
                            <th className="py-3 px-3.5">Emp ID</th>
                            <th className="py-3 px-3.5">Employee</th>
                            <th className="py-3 px-3.5">Project</th>
                            <th className="py-3 px-3.5">Task Name</th>
                            <th className="py-3 px-3.5">Description</th>
                            <th className="py-3 px-3.5">Start (IST)</th>
                            <th className="py-3 px-3.5">End (IST)</th>
                            <th className="py-3 px-3.5 text-right">Duration</th>
                            <th className="py-3 px-3.5 text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {(() => {
                            const tasksList = taskReportData.tasks || [];
                            const filtered = dailyTaskCardFilter && dailyTaskCardFilter !== 'total'
                              ? tasksList.filter((t: any) => {
                                  if (dailyTaskCardFilter === 'pending') return Boolean(t.is_pending || t.status === 'NOT_STARTED');
                                  if (dailyTaskCardFilter === 'just_started') return Boolean(t.is_just_started);
                                  if (dailyTaskCardFilter === 'in_progress') return Boolean(t.is_in_progress || (t.status === 'IN_PROGRESS' || t.status === 'PAUSED'));
                                  if (dailyTaskCardFilter === 'completed') return Boolean(t.is_completed || t.status === 'COMPLETED');
                                  return true;
                                })
                              : tasksList;

                            if (filtered.length === 0) {
                              return (
                                <tr>
                                  <td colSpan={10} className="py-8 text-center text-slate-400">
                                    <p className="text-xs font-semibold">No tasks match the active card filter "{dailyTaskCardFilter}".</p>
                                    <button
                                      type="button"
                                      onClick={() => setDailyTaskCardFilter(null)}
                                      className="mt-2 text-xs text-indigo-600 underline font-bold"
                                    >
                                      Show All Tasks
                                    </button>
                                  </td>
                                </tr>
                              );
                            }

                            return filtered.map((t: any, idx: number) => (
                              <tr key={t.task_log_id || idx} className="hover:bg-indigo-50/20 transition text-xs">
                                <td className="py-3 px-3.5 text-slate-400 font-mono">{idx + 1}</td>
                                <td className="py-3 px-3.5 font-mono font-bold text-indigo-700">
                                  {t.employee_id || '-'}
                                </td>
                                <td className="py-3 px-3.5">
                                  <p className="font-bold text-slate-900">{t.employee_name}</p>
                                  <span className="text-[10px] text-slate-400">{t.department}</span>
                                </td>
                                <td className="py-3 px-3.5">
                                  <span className="clay-pill px-2 py-0.5 text-[11px] font-semibold bg-indigo-50/80 border-indigo-200/70 text-indigo-700">
                                    {t.project_name}
                                  </span>
                                </td>
                                <td className="py-3 px-3.5">
                                  <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                                    <span>{t.task_name}</span>
                                    {t.is_just_started && (
                                      <span className="clay-pill px-1.5 py-0.2 text-[9px] font-bold bg-purple-50 text-purple-700 border border-purple-200">
                                        Just Started
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-3 px-3.5 text-slate-600 max-w-xs truncate" title={t.description}>
                                  {t.description || '-'}
                                </td>
                                <td className="py-3 px-3.5 font-mono text-slate-600 whitespace-nowrap">{t.start_time}</td>
                                <td className="py-3 px-3.5 font-mono text-slate-600 whitespace-nowrap">
                                  {t.end_time === 'In progress' ? (
                                    <span className="text-amber-700 font-bold italic">In Progress</span>
                                  ) : (
                                    t.end_time
                                  )}
                                </td>
                                <td className="py-3 px-3.5 font-mono text-indigo-600 font-bold text-right whitespace-nowrap">
                                  {t.duration_formatted}
                                </td>
                                <td className="py-3 px-3.5 text-center whitespace-nowrap">
                                  <span className={`clay-pill px-2.5 py-0.5 text-[11px] font-bold ${
                                    t.status === 'NOT_STARTED'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : t.status === 'IN_PROGRESS'
                                      ? 'bg-blue-50 text-blue-800 border-blue-200'
                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  }`}>
                                    {t.status === 'NOT_STARTED' ? 'Pending' : t.status === 'IN_PROGRESS' ? 'In Progress' : 'Completed'}
                                  </span>
                                </td>
                              </tr>
                            ));
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
            )}
          </div>
        )}

        {/* TAB 2: SEPARATE DEDICATED ANALYTICS DASHBOARD MODULE */}
        {activeTab === 'analytics' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            <RechartsAnalyticsDashboard
              onNavigateToTimesheet={() => navigate('/timesheet')}
              showTitle={true}
            />
          </div>
        )}

        {/* TAB 4: REPORTS & EXPORTS (EMPLOYEES ONLY) */}
        {activeTab === 'reports' && (
          <div className="clay-card p-5 sm:p-7 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 tracking-tight">Attendance & Task Reports</h3>
                <p className="text-xs text-slate-500 font-medium mt-0.5">Generate verified payroll and attendance records for all staff (IST)</p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleExport('csv')}
                  className="clay-btn clay-btn-secondary text-xs flex items-center gap-1.5"
                >
                  <Download size={14} />
                  <span>Export CSV</span>
                </button>
                <button
                  onClick={() => handleExport('xlsx')}
                  className="clay-btn clay-btn-success text-xs flex items-center gap-1.5"
                >
                  <FileSpreadsheet size={14} />
                  <span>Export Excel (.xlsx)</span>
                </button>
              </div>
            </div>

            {/* Summary KPI Cards matching screen and export */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
              <div className="clay-card-flat p-4 sm:p-5 border-indigo-100">
                <p className="text-[11px] font-bold text-indigo-700 uppercase tracking-wider">Filtered Records</p>
                <p className="text-2xl font-black text-slate-900 mt-1">{reportsSummary?.total_records ?? reports.length}</p>
                <p className="text-[11px] text-slate-500 mt-0.5">Workdays in current report view</p>
              </div>
              <div className="clay-card-flat p-4 sm:p-5 border-emerald-100">
                <p className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">Total Work Duration</p>
                <p className="text-2xl font-black text-slate-900 mt-1 font-mono">
                  {formatHumanReadableDuration(reportsSummary?.total_work_seconds || 0)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">Sum of all tracked active work</p>
              </div>
              <div className="clay-card-flat p-4 sm:p-5 border-amber-100">
                <p className="text-[11px] font-bold text-amber-700 uppercase tracking-wider">Total Break Duration</p>
                <p className="text-2xl font-black text-slate-900 mt-1 font-mono">
                  {formatHumanReadableDuration(reportsSummary?.total_break_seconds || 0)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">Sum of all logged pause intervals</p>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="clay-inset-well p-4 rounded-2xl space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-200/80">
                <div className="flex items-center gap-2">
                  <Filter size={14} className="text-indigo-600" />
                  <span className="text-xs font-bold text-slate-700">Filter Period:</span>
                  <div className="inline-flex rounded-xl bg-slate-200/70 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setReportDateMode('range')}
                      className={`px-3 py-1 rounded-lg font-bold transition ${reportDateMode === 'range' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      Date Range
                    </button>
                    <button
                      type="button"
                      onClick={() => setReportDateMode('month')}
                      className={`px-3 py-1 rounded-lg font-bold transition ${reportDateMode === 'month' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      Specific Month
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setStartDate('');
                    setEndDate('');
                    setFilterDept('');
                    setFilterEmpId('');
                    setReportFilterProject('');
                    setReportFilterTask('');
                    setReportDateMode('range');
                  }}
                  className="text-xs font-bold text-indigo-600 hover:text-indigo-800 underline"
                >
                  Clear All Filters
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                {reportDateMode === 'range' ? (
                  <>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Start Date</label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="clay-input w-full text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">End Date</label>
                      <input
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="clay-input w-full text-sm font-mono"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Month</label>
                      <select
                        value={reportMonth}
                        onChange={(e) => setReportMonth(e.target.value)}
                        className="clay-input w-full text-sm"
                      >
                        <option value="1">January</option>
                        <option value="2">February</option>
                        <option value="3">March</option>
                        <option value="4">April</option>
                        <option value="5">May</option>
                        <option value="6">June</option>
                        <option value="7">July</option>
                        <option value="8">August</option>
                        <option value="9">September</option>
                        <option value="10">October</option>
                        <option value="11">November</option>
                        <option value="12">December</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Year</label>
                      <input
                        type="number"
                        value={reportYear}
                        onChange={(e) => setReportYear(e.target.value)}
                        className="clay-input w-full text-sm font-mono"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Employee</label>
                  <select
                    value={filterEmpId}
                    onChange={(e) => setFilterEmpId(e.target.value)}
                    className="clay-input w-full text-sm"
                  >
                    <option value="">All Employees</option>
                    {employeeOnlyList.map((u) => (
                      <option key={u.id} value={u.id}>{u.name} ({u.employee_id || u.email})</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Department</label>
                  <input
                    type="text"
                    placeholder="e.g. Engineering"
                    value={filterDept}
                    onChange={(e) => setFilterDept(e.target.value)}
                    className="clay-input w-full text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Project</label>
                  <input
                    type="text"
                    placeholder="Filter project..."
                    value={reportFilterProject}
                    onChange={(e) => setReportFilterProject(e.target.value)}
                    className="clay-input w-full text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Task</label>
                  <input
                    type="text"
                    placeholder="Filter task..."
                    value={reportFilterTask}
                    onChange={(e) => setReportFilterTask(e.target.value)}
                    className="clay-input w-full text-sm"
                  />
                </div>
              </div>
            </div>

            {/* Reports Table */}
            <div className="clay-card-flat overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200/80 text-slate-600 text-[11px] uppercase tracking-wider bg-slate-50/90 font-bold">
                    <th className="py-3 px-3.5">Date (IST)</th>
                    <th className="py-3 px-3.5">Emp ID</th>
                    <th className="py-3 px-3.5">Employee</th>
                    <th className="py-3 px-3.5">Project</th>
                    <th className="py-3 px-3.5">Task Name</th>
                    <th className="py-3 px-3.5">Description</th>
                    <th className="py-3 px-3.5">Status</th>
                    <th className="py-3 px-3.5">Start Time</th>
                    <th className="py-3 px-3.5">End Time</th>
                    <th className="py-3 px-3.5 text-right">Work Time</th>
                    <th className="py-3 px-3.5 text-right">Break Time</th>
                    <th className="py-3 px-3.5 text-right">Total Daily Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingReports ? (
                    <tr>
                      <td colSpan={12} className="py-12 text-center text-slate-500">
                        <RefreshCw size={24} className="mx-auto mb-2 text-indigo-600 animate-spin" />
                        <p className="font-semibold text-xs text-slate-700">Loading attendance & task reports...</p>
                      </td>
                    </tr>
                  ) : reportsError ? (
                    <tr>
                      <td colSpan={12} className="py-12 text-center text-rose-600">
                        <AlertTriangle size={32} className="mx-auto mb-2 text-rose-500" />
                        <p className="font-bold text-rose-800 text-sm">Failed to load attendance records</p>
                        <p className="text-xs text-rose-600 mt-1">{reportsError}</p>
                        <button
                          type="button"
                          onClick={() => loadReports()}
                          className="mt-4 clay-btn clay-btn-primary text-xs px-3.5 py-1.5 font-bold"
                        >
                          Retry Request
                        </button>
                      </td>
                    </tr>
                  ) : reports.length === 0 ? (
                    <tr>
                      <td colSpan={12} className="py-12 text-center text-slate-400">
                        <FileSpreadsheet size={32} className="mx-auto mb-2 text-slate-300" />
                        <p className="font-bold text-slate-700 text-sm">No attendance records found for the selected dates.</p>
                        <p className="text-xs text-slate-400 mt-1">Try adjusting the date range or employee/project filters.</p>
                        <div className="mt-4 flex items-center justify-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              setStartDate('');
                              setEndDate('');
                              setFilterDept('');
                              setFilterEmpId('');
                              setReportFilterProject('');
                              setReportFilterTask('');
                              setReportDateMode('range');
                            }}
                            className="clay-btn clay-btn-secondary text-xs px-3.5 py-1.5 font-bold"
                          >
                            Reset Filters
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {reports.map((r, idx) => (
                        <tr key={idx} className="hover:bg-indigo-50/20 transition text-xs">
                          <td className="py-3.5 px-3.5 text-slate-700 font-medium whitespace-nowrap">{r.date}</td>
                          <td className="py-3.5 px-3.5 font-mono font-bold text-indigo-700 whitespace-nowrap">
                            {r.employee_id || '-'}
                          </td>
                          <td className="py-3.5 px-3.5">
                            <p className="text-slate-900 font-bold">{r.employee_name}</p>
                            <span className="text-[10px] text-slate-400">{r.department}</span>
                          </td>
                          <td className="py-3.5 px-3.5">
                            {r.project && r.project !== '-' ? (
                              <span className="clay-pill px-2 py-0.5 text-[11px] font-semibold bg-indigo-50/80 border-indigo-200/70 text-indigo-700">
                                {r.project}
                              </span>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                          <td className="py-3.5 px-3.5 text-slate-800 font-bold">{r.task || '-'}</td>
                          <td className="py-3.5 px-3.5 text-slate-600 max-w-xs truncate" title={r.description}>
                            {r.description || '-'}
                          </td>
                          <td className="py-3.5 px-3.5 whitespace-nowrap">
                            <span className={`clay-pill px-2 py-0.5 text-[11px] font-bold ${
                              r.status === 'Working' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' :
                              r.status === 'On Break' ? 'bg-amber-50 text-amber-800 border border-amber-200' :
                              r.status === 'Ended' ? 'bg-slate-100 text-slate-700 border border-slate-200' :
                              'bg-slate-100 text-slate-700'
                            }`}>
                              {r.status}
                            </span>
                          </td>
                          <td className="py-3.5 px-3.5 font-mono text-slate-600 whitespace-nowrap">{r.start_time}</td>
                          <td className="py-3.5 px-3.5 font-mono text-slate-600 whitespace-nowrap">{r.end_time}</td>
                          <td className="py-3.5 px-3.5 font-mono text-emerald-700 text-right font-bold whitespace-nowrap">
                            {formatHumanReadableDuration(r.total_work_seconds || Math.round(r.work_hours * 3600))}
                          </td>
                          <td className="py-3.5 px-3.5 font-mono text-amber-700 text-right font-bold whitespace-nowrap">
                            {formatHumanReadableDuration(r.total_break_seconds || Math.round(r.break_hours * 3600))}
                          </td>
                          <td className="py-3.5 px-3.5 font-mono text-indigo-700 text-right font-bold whitespace-nowrap">
                            {r.total_daily_duration || '-'}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50/90 font-bold border-t-2 border-slate-200 text-xs">
                        <td colSpan={9} className="py-4 px-3.5 text-slate-800 uppercase tracking-wider text-right">
                          Report Totals:
                        </td>
                        <td className="py-4 px-3.5 font-mono text-emerald-700 text-right font-black whitespace-nowrap">
                          {formatHumanReadableDuration(reportsSummary?.total_work_seconds || 0)}
                        </td>
                        <td className="py-4 px-3.5 font-mono text-amber-700 text-right font-black whitespace-nowrap">
                          {formatHumanReadableDuration(reportsSummary?.total_break_seconds || 0)}
                        </td>
                        <td className="py-4 px-3.5 font-mono text-indigo-700 text-right font-black whitespace-nowrap">
                          {reportsSummary?.total_daily_duration || '-'}
                        </td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: USER MANAGEMENT */}
        {activeTab === 'users' && (
          <div className="space-y-6">
            {/* Pending Approvals Section */}
            {pendingUsers.length > 0 && (
              <div className="clay-card border-amber-200/90 bg-amber-50/70 p-5 sm:p-7 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2.5 bg-amber-100 rounded-xl text-amber-800 shadow-2xs">
                      <UserCheck size={18} />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-amber-950 tracking-tight">
                        Pending Registrations ({pendingUsers.length})
                      </h3>
                      <p className="text-xs text-amber-700 font-medium mt-0.5">Review and verify new employee accounts</p>
                    </div>
                  </div>
                  <span className="clay-pill text-xs text-amber-900 bg-amber-100 px-3 py-1 font-bold border-amber-200">
                    Awaiting Approval
                  </span>
                </div>

                <div className="clay-card-flat overflow-hidden bg-white/90">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-amber-100 text-amber-900 text-[11px] uppercase tracking-wider bg-amber-50/80 font-bold">
                        <th className="py-3 px-3.5">Employee</th>
                        <th className="py-3 px-3.5">Email</th>
                        <th className="py-3 px-3.5">Registered</th>
                        <th className="py-3 px-3.5 text-right">Decision</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100/60">
                      {pendingUsers.map((u) => (
                        <tr key={u.id} className="hover:bg-amber-50/40 transition text-xs">
                          <td className="py-3 px-3.5 font-bold text-slate-900">{u.name}</td>
                          <td className="py-3 px-3.5 font-mono text-slate-600">{u.email}</td>
                          <td className="py-3 px-3.5 text-slate-500 font-mono">
                            {u.date_joined ? u.date_joined.slice(0, 16).replace('T', ' ') : '-'}
                          </td>
                          <td className="py-3 px-3.5 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleApproveUser(u.id)}
                                className="clay-btn clay-btn-success text-xs py-1.5 px-3 flex items-center gap-1.5"
                              >
                                <UserCheck size={14} />
                                <span>Approve</span>
                              </button>
                              <button
                                onClick={() => handleRejectUser(u.id)}
                                className="clay-btn clay-btn-danger text-xs py-1.5 px-3 flex items-center gap-1.5"
                              >
                                <UserX size={14} />
                                <span>Reject</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Main User Roster */}
            <div className="clay-card p-5 sm:p-7 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 tracking-tight">User Management</h3>
                  <p className="text-xs text-slate-500 font-medium mt-0.5">Manage all employee and administrator credentials and permissions</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleOpenAddUserModal}
                    className="clay-btn clay-btn-primary text-xs flex items-center gap-2"
                  >
                    <Plus size={16} />
                    <span>Add User</span>
                  </button>
                </div>
              </div>

              {/* User Search Bar */}
              <div className="relative">
                <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search users by name, email, department, or employee ID..."
                  value={userSearchQuery}
                  onChange={(e) => setUserSearchQuery(e.target.value)}
                  className="clay-input has-icons-both w-full pl-11 pr-10 text-sm min-h-[44px]"
                />
                {userSearchQuery && (
                  <button
                    onClick={() => setUserSearchQuery('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600 p-1 rounded-md"
                    title="Clear search"
                  >
                    ✕
                  </button>
                )}
              </div>

              <div className="clay-card-flat overflow-hidden">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200/80 text-slate-600 text-[11px] uppercase tracking-wider bg-slate-50/90 font-bold">
                      <th className="py-3 px-3.5">Emp ID</th>
                      <th className="py-3 px-3.5">Name & Email</th>
                      <th className="py-3 px-3.5">Department</th>
                      <th className="py-3 px-3.5">Designation / Position</th>
                      <th className="py-3 px-3.5">Shift Slot</th>
                      <th className="py-3 px-3.5">Access Role</th>
                      <th className="py-3 px-3.5">Approval</th>
                      <th className="py-3 px-3.5">Status</th>
                      <th className="py-3 px-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredUsersList.map((u) => (
                      <tr key={u.id} className="hover:bg-indigo-50/20 transition text-xs">
                        <td className="py-3.5 px-3.5">
                          {u.employee_id ? (
                            <span className="clay-pill font-mono text-xs font-bold px-2 py-0.5 bg-indigo-50 text-indigo-700 border-indigo-200/70">
                              {u.employee_id}
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5">
                          <p className="font-bold text-slate-900 text-xs sm:text-sm">{u.name}</p>
                          <p className="text-[11px] text-slate-500 font-mono">{u.email}</p>
                        </td>
                        <td className="py-3.5 px-3.5 text-slate-700 font-medium text-xs">
                          {u.department || 'Unassigned'}
                        </td>
                        <td className="py-3.5 px-3.5">
                          {u.designation ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                              <Sparkles size={11} className="text-indigo-600" />
                              <span>{u.designation}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400 text-xs italic">Unspecified</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-mono font-bold text-slate-800 text-[11px] flex items-center gap-1">
                              <Clock size={11} className="text-indigo-600 shrink-0" />
                              {formatShiftSlot(u.slot_in_time, u.slot_out_time)}
                            </span>
                            <span className="text-[10px] text-slate-400 font-medium">
                              Grace: {u.grace_minutes != null ? u.grace_minutes : 15}m
                            </span>
                          </div>
                        </td>
                        <td className="py-3.5 px-3.5">
                          <span className={`clay-pill px-2.5 py-0.5 text-[11px] font-bold ${
                            u.role === 'ADMIN' ? 'bg-purple-50 text-purple-700 border-purple-200 font-bold' : 'bg-slate-100 text-slate-700'
                          }`}>
                            {u.role === 'ADMIN' ? 'Admin' : 'Employee'}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5">
                          <span className={`clay-pill px-2.5 py-0.5 text-[11px] font-bold ${
                            u.approval_status === 'APPROVED'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : u.approval_status === 'PENDING'
                              ? 'bg-amber-100 text-amber-800 border-amber-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}>
                            {u.approval_status || 'APPROVED'}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5">
                          <span className={`clay-pill px-2 py-0.5 text-[11px] font-bold ${
                            u.is_active ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}>
                            {u.is_active ? 'Active' : 'Deactivated'}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {u.approval_status === 'PENDING' && (
                              <>
                                <button
                                  onClick={() => handleApproveUser(u.id)}
                                  className="clay-btn clay-btn-success text-xs py-1 px-2.5"
                                  title="Approve registration"
                                >
                                  Approve
                                </button>
                                <button
                                  onClick={() => handleRejectUser(u.id)}
                                  className="clay-btn clay-btn-danger text-xs py-1 px-2.5"
                                  title="Reject registration"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            <button
                              onClick={() => handleOpenEditUserModal(u)}
                              className="clay-btn p-1.5 text-slate-700 hover:text-indigo-600"
                              title="Edit user position & access"
                            >
                              <Edit2 size={13} />
                            </button>
                            {u.role !== 'ADMIN' && (
                              <button
                                onClick={() => handleToggleUserActive(u)}
                                className={`clay-pill px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                                  u.is_active
                                    ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                                    : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                }`}
                              >
                                {u.is_active ? 'Deactivate' : 'Reactivate'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredUsersList.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-400">
                          <Users size={32} className="mx-auto mb-2 text-slate-300" />
                          <p className="font-bold text-slate-700 text-sm">No users match your search.</p>
                          <p className="text-xs text-slate-400 mt-1">Try searching with a different term or clear the search query.</p>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 6: INVITATIONS */}
        {activeTab === 'invitations' && (
          <div className="clay-card p-5 sm:p-7 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl clay-inset-well flex items-center justify-center text-blue-600">
                    <KeyRound size={17} />
                  </div>
                  <span>Company Invitations & Onboarding</span>
                </h3>
                <p className="text-xs text-slate-500 font-medium mt-1">
                  Generate secure single-use codes and invite links for private employee registration
                </p>
              </div>
              <button
                onClick={() => {
                  setCreatedInviteResult(null);
                  setShowCreateInviteModal(true);
                }}
                className="clay-btn clay-btn-primary px-4 py-2 text-xs font-bold flex items-center gap-2 self-start sm:self-auto"
              >
                <Plus size={16} />
                <span>Generate Invitation</span>
              </button>
            </div>

            {/* Newly Created Invitation Banner */}
            {createdInviteResult && (
              <div className="p-5 clay-inset-well border border-blue-200/70 rounded-2xl space-y-3 bg-blue-50/50 backdrop-blur-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-900 flex items-center gap-1.5">
                    <CheckCircle2 size={16} className="text-emerald-600" />
                    Invitation Code Generated Successfully
                  </span>
                  <button onClick={() => setCreatedInviteResult(null)} className="text-slate-500 hover:text-slate-800 text-xs font-bold transition">
                    Dismiss
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="clay-card-flat p-3.5 rounded-xl flex items-center justify-between">
                    <div>
                      <p className="text-[11px] text-slate-500 uppercase font-bold">Invitation Code</p>
                      <p className="font-mono text-sm font-black text-slate-900 mt-0.5">{createdInviteResult.code}</p>
                    </div>
                    <button
                      onClick={() => copyToClipboard(createdInviteResult.code, 'Invitation Code')}
                      className="clay-btn clay-btn-primary px-3 py-1.5 text-xs font-bold flex items-center gap-1"
                    >
                      <Copy size={13} />
                      <span>Copy Code</span>
                    </button>
                  </div>
                  <div className="clay-card-flat p-3.5 rounded-xl flex items-center justify-between">
                    <div className="truncate mr-2">
                      <p className="text-[11px] text-slate-500 uppercase font-bold">Registration Link</p>
                      <p className="font-mono text-xs text-slate-600 mt-0.5 truncate">
                        {`${window.location.origin}/signup?code=${createdInviteResult.code}`}
                      </p>
                    </div>
                    <button
                      onClick={() => copyToClipboard(`${window.location.origin}/signup?code=${createdInviteResult.code}`, 'Invitation Link')}
                      className="clay-btn clay-btn-primary px-3 py-1.5 text-xs font-bold flex items-center gap-1 shrink-0"
                    >
                      <Link2 size={13} />
                      <span>Copy Link</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Invitations Table */}
            <div className="clay-card-flat overflow-x-auto rounded-2xl border border-slate-200/70">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200/80 text-slate-500 text-[11px] uppercase tracking-wider bg-slate-100/70 font-bold">
                    <th className="py-3 px-3.5">Code</th>
                    <th className="py-3 px-3.5">Recipient Restriction</th>
                    <th className="py-3 px-3.5">Status</th>
                    <th className="py-3 px-3.5">Created / Expires</th>
                    <th className="py-3 px-3.5">Used By</th>
                    <th className="py-3 px-3.5">Notes</th>
                    <th className="py-3 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100/80">
                  {invitationsList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400 text-xs">
                        <KeyRound size={28} className="mx-auto mb-2 text-slate-300" />
                        <p className="font-semibold text-slate-600">No invitations generated yet.</p>
                        <p className="text-slate-400 mt-0.5">Click "Generate Invitation" to invite new staff members.</p>
                      </td>
                    </tr>
                  ) : (
                    invitationsList.map((inv) => (
                      <tr key={inv.id} className="hover:bg-white/60 transition text-xs">
                        <td className="py-3.5 px-3.5 font-mono font-bold text-slate-900">
                          <span className="px-2 py-1 clay-inset-well rounded-md text-slate-800">
                            {inv.code}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5">
                          {inv.recipient_email ? (
                            <span className="text-slate-800 font-mono font-medium">{inv.recipient_email}</span>
                          ) : (
                            <span className="text-slate-400 italic">Anyone with code</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5">
                          <span className={`clay-pill text-[11px] font-bold ${
                            inv.status === 'Active'
                              ? 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80'
                              : inv.status === 'Used'
                              ? 'bg-blue-50/90 text-blue-700 border-blue-200/80'
                              : inv.status === 'Expired'
                              ? 'bg-amber-50/90 text-amber-700 border-amber-200/80'
                              : 'bg-rose-50/90 text-rose-700 border-rose-200/80'
                          }`}>
                            {inv.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5 text-slate-600 font-mono">
                          <div>Created: {inv.created_at ? inv.created_at.slice(0, 10) : '-'}</div>
                          {inv.expires_at && (
                            <div className="text-[11px] text-slate-400">Expires: {inv.expires_at.slice(0, 10)}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5 text-slate-700 font-medium">
                          {inv.used_by || <span className="text-slate-400">-</span>}
                        </td>
                        <td className="py-3.5 px-3.5 text-slate-500 italic max-w-xs truncate">
                          {inv.notes || '-'}
                        </td>
                        <td className="py-3.5 px-3.5 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => copyToClipboard(inv.code, 'Invitation Code')}
                              className="clay-btn clay-btn-secondary p-1.5 text-slate-700"
                              title="Copy Code"
                            >
                              <Copy size={13} />
                            </button>
                            <button
                              onClick={() => copyToClipboard(`${window.location.origin}/signup?code=${inv.code}`, 'Invitation Link')}
                              className="clay-btn clay-btn-secondary p-1.5 text-slate-700"
                              title="Copy Link"
                            >
                              <Link2 size={13} />
                            </button>
                            {inv.status === 'Active' && (
                              <button
                                onClick={() => handleRevokeInvitation(inv.id)}
                                className="clay-btn clay-btn-danger px-2.5 py-1 text-xs font-bold"
                                title="Revoke Invitation"
                              >
                                Revoke
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

      </main>
      </div>

      {/* ADD / EDIT USER MODAL */}
      {showAddUserModal && (
        <div className="clay-modal-overlay overscroll-contain">
          <div
            className="clay-modal-dialog max-w-lg w-full flex flex-col overflow-hidden shadow-2xl"
            style={{ maxHeight: 'min(80vh, 720px)' }}
          >
            {/* Modal Header (Fixed at top) */}
            <div className="shrink-0 px-6 py-4 border-b border-slate-200/80 flex items-center justify-between bg-white/70 backdrop-blur-xs">
              <h3 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                {editUserData ? 'Edit User Details' : 'Add New User'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowAddUserModal(false);
                  setShowUserPassword(false);
                }}
                className="clay-btn clay-btn-secondary p-1.5 text-slate-400 hover:text-slate-700 transition"
              >
                <X size={18} />
              </button>
            </div>

            {/* Form Container with Internal Scrollable Body and Fixed Footer */}
            <form onSubmit={handleSaveUser} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              {/* Scrollable Form Body */}
              <div
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 py-4 space-y-3"
                style={{
                  scrollbarWidth: 'thin',
                  scrollbarColor: '#cbd5e1 transparent',
                }}
              >
                {editUserData && editUserData.employee_id && (
                  <div className="p-3 clay-inset-well rounded-xl flex items-center justify-between text-xs">
                    <div>
                      <span className="text-slate-700 font-bold">Permanent Employee ID</span>
                      <p className="text-[11px] text-slate-500">Immutable across attendance logs</p>
                    </div>
                    <span className="clay-pill font-mono text-xs font-bold bg-blue-50/90 text-blue-700 border-blue-200">
                      {editUserData.employee_id}
                    </span>
                  </div>
                )}

                {!editUserData && (
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Username / Sign-in ID</label>
                    <input
                      type="text"
                      placeholder="e.g. ayush or ayush@knowletive.com"
                      value={userFormData.username || ''}
                      onChange={(e) => setUserFormData({ ...userFormData, username: e.target.value })}
                      required
                      className="clay-input w-full text-sm py-2"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">First Name</label>
                    <input
                      type="text"
                      value={userFormData.first_name}
                      onChange={(e) => setUserFormData({ ...userFormData, first_name: e.target.value })}
                      required
                      className="clay-input w-full text-sm py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Last Name</label>
                    <input
                      type="text"
                      value={userFormData.last_name}
                      onChange={(e) => setUserFormData({ ...userFormData, last_name: e.target.value })}
                      required
                      className="clay-input w-full text-sm py-2"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Work Email</label>
                  <input
                    type="email"
                    placeholder="name@knowletive.com"
                    value={userFormData.email}
                    onChange={(e) => setUserFormData({ ...userFormData, email: e.target.value })}
                    required
                    className="clay-input w-full text-sm py-2"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Department</label>
                  <input
                    type="text"
                    placeholder="e.g. Design, Engineering"
                    value={userFormData.department}
                    onChange={(e) => setUserFormData({ ...userFormData, department: e.target.value })}
                    className="clay-input w-full text-sm py-2"
                  />
                </div>

                {/* 1. Job Function / Designation */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Job Function / Designation
                  </label>
                  <select
                    value={designationChoice}
                    onChange={(e) => handleDesignationChoiceChange(e.target.value)}
                    className="clay-input w-full text-sm cursor-pointer font-medium py-2"
                  >
                    <option value="Software Developer">Software Developer</option>
                    <option value="HR">HR</option>
                    <option value="Data Analyst">Data Analyst</option>
                    <option value="OTHER">Other — specify designation</option>
                    <option value="">Unspecified</option>
                  </select>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Controls automatic task suggestions (Developer, HR, Analyst).
                  </p>
                </div>

                {/* Custom designation field when Other is selected */}
                {designationChoice === 'OTHER' && (
                  <div className="animate-in fade-in-50 duration-150">
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Custom Designation <span className="text-rose-500 font-bold">* Required</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. DevOps Engineer, QA Tester, Operations..."
                      value={customDesignation}
                      onChange={(e) => handleCustomDesignationChange(e.target.value)}
                      className="clay-input w-full text-sm font-medium py-2"
                      autoFocus
                    />
                  </div>
                )}

                {/* Individual Shift Timing Slot & Grace Period */}
                <div className="p-3 bg-slate-50/90 rounded-2xl border border-slate-200/80 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <Clock size={13} className="text-indigo-600" />
                      <span>Assigned Shift Slot & Timings</span>
                    </label>
                    <span className="text-[10px] font-semibold text-slate-400">Used for Late & Early Tracking</span>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift Preset</label>
                    <select
                      value={shiftPreset}
                      onChange={(e) => {
                        const val = e.target.value;
                        setShiftPreset(val);
                        const match = SHIFT_PRESETS.find(p => p.id === val);
                        if (match && match.id !== 'CUSTOM') {
                          setUserFormData(prev => ({
                            ...prev,
                            slot_in_time: match.inTime,
                            slot_out_time: match.outTime,
                          }));
                        }
                      }}
                      className="clay-input w-full text-xs font-medium cursor-pointer py-1.5"
                    >
                      {SHIFT_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">In-Time Slot (IST)</label>
                      <input
                        type="time"
                        required
                        value={userFormData.slot_in_time}
                        onChange={(e) => {
                          const newIn = e.target.value;
                          const autoOut = addHoursToHHMM(newIn, 9);
                          setUserFormData(prev => ({
                            ...prev,
                            slot_in_time: newIn,
                            slot_out_time: autoOut || prev.slot_out_time,
                          }));
                          const matched = SHIFT_PRESETS.find(p => p.id !== 'CUSTOM' && p.inTime === newIn && p.outTime === (autoOut || userFormData.slot_out_time));
                          setShiftPreset(matched ? matched.id : 'CUSTOM');
                        }}
                        className="clay-input w-full text-xs font-mono font-medium py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Out-Time Slot (IST)</label>
                      <input
                        type="time"
                        required
                        value={userFormData.slot_out_time}
                        onChange={(e) => {
                          setUserFormData(prev => ({ ...prev, slot_out_time: e.target.value }));
                          setShiftPreset('CUSTOM');
                        }}
                        className="clay-input w-full text-xs font-mono font-medium py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Grace Period (mins)</label>
                      <input
                        type="number"
                        min={0}
                        max={120}
                        value={userFormData.grace_minutes}
                        onChange={(e) => setUserFormData(prev => ({ ...prev, grace_minutes: parseInt(e.target.value, 10) || 0 }))}
                        className="clay-input w-full text-xs font-mono font-medium py-1.5"
                        placeholder="15"
                      />
                    </div>
                  </div>
                  <p className="text-[10px] text-slate-500 leading-normal">
                    Clock-in after In-Time + Grace Period is flagged as Late. Clock-out before Out-Time is flagged as Early Going.
                  </p>
                </div>

                {/* 2. Access Role & Password */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Access Role
                    </label>
                    <select
                      value={userFormData.role}
                      disabled={editUserData && editUserData.id === currentUser?.id}
                      onChange={(e) => setUserFormData({ ...userFormData, role: e.target.value })}
                      className="clay-input w-full text-sm cursor-pointer font-medium py-2 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <option value="EMPLOYEE">Employee</option>
                      <option value="ADMIN">Admin</option>
                    </select>
                    {editUserData && editUserData.id === currentUser?.id ? (
                      <p className="text-[10px] text-indigo-600 mt-1 font-semibold">
                        Your active Admin account cannot be demoted to Employee.
                      </p>
                    ) : (
                      <p className="text-[10px] text-slate-400 mt-1">
                        Admin grants administrative access; independent of job function.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="user-form-password" className="block text-xs font-bold text-slate-700 mb-1">
                      {editUserData ? 'New Password (optional)' : 'Password'}
                    </label>
                    <div className="relative flex items-center">
                      <input
                        id="user-form-password"
                        type={showUserPassword ? 'text' : 'password'}
                        placeholder={editUserData ? 'Leave blank to keep current' : '••••••••'}
                        value={userFormData.password}
                        onChange={(e) => setUserFormData({ ...userFormData, password: e.target.value })}
                        required={!editUserData}
                        autoComplete="new-password"
                        className="clay-input has-icon-right w-full text-sm pr-11 py-2 min-h-[40px]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowUserPassword(!showUserPassword)}
                        aria-label={showUserPassword ? 'Hide password' : 'Show password'}
                        title={showUserPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-0 pr-2.5 h-full flex items-center text-slate-400 hover:text-slate-600 focus:outline-none focus:text-indigo-600 transition-colors cursor-pointer"
                      >
                        {showUserPassword ? (
                          <EyeOff size={15} className="shrink-0" aria-hidden="true" />
                        ) : (
                          <Eye size={15} className="shrink-0" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Fixed / Sticky Footer Buttons */}
              <div className="shrink-0 px-6 py-3.5 bg-slate-50/80 border-t border-slate-200/80 flex items-center justify-end gap-3 backdrop-blur-xs">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddUserModal(false);
                    setShowUserPassword(false);
                  }}
                  className="clay-btn clay-btn-secondary px-4 py-2 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="clay-btn clay-btn-primary px-5 py-2 text-xs font-bold shadow-sm"
                >
                  Save User
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EMPLOYEE MONTHLY ATTENDANCE BREAKDOWN MODAL */}
      {showEmployeeMonthlyModal && selectedEmployeeMonthlyDetails && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog max-w-5xl w-full p-6 sm:p-7 max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-4 border-b border-slate-200/80">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold text-slate-900">
                    {selectedEmployeeMonthlyDetails.name}
                  </h3>
                  <span className="px-2 py-0.5 rounded font-mono text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                    {selectedEmployeeMonthlyDetails.employee_id}
                  </span>
                </div>
                <p className="text-xs text-slate-500 font-medium mt-1">
                  {selectedEmployeeMonthlyDetails.department} • {selectedEmployeeMonthlyDetails.designation} • {adminMonthlyAttendanceData?.month_name || `${new Date(adminAttendanceYear, adminAttendanceMonth - 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })}`}
                </p>
                <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                  <span className="clay-pill px-2.5 py-0.5 text-[11px] font-bold bg-indigo-50 text-indigo-700 border-indigo-200 flex items-center gap-1">
                    <Clock size={11} />
                    Shift Slot: {selectedEmployeeMonthlyDetails.shift_display || formatShiftSlot(selectedEmployeeMonthlyDetails.slot_in_time, selectedEmployeeMonthlyDetails.slot_out_time)}
                  </span>
                  <span className="clay-pill px-2 py-0.5 text-[11px] font-medium bg-slate-100 text-slate-600 border-slate-200">
                    Grace: {selectedEmployeeMonthlyDetails.grace_minutes ?? 15} mins
                  </span>
                </div>
              </div>
              <button
                onClick={() => setShowEmployeeMonthlyModal(false)}
                className="clay-btn clay-btn-secondary p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            {/* Monthly Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 my-4">
              <div 
                onClick={() => setMonthlyDetailTab('late')}
                className={`p-3.5 rounded-xl border transition cursor-pointer ${
                  monthlyDetailTab === 'late'
                    ? 'bg-amber-50/90 border-amber-300 ring-2 ring-amber-400/30'
                    : 'bg-amber-50/40 border-amber-200/60 hover:bg-amber-50/70'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-amber-800">Late Arrivals</span>
                  <Clock size={15} className="text-amber-600" />
                </div>
                <p className="text-2xl font-black text-amber-900 mt-1">
                  {selectedEmployeeMonthlyDetails.late_arrivals_count} <span className="text-xs font-medium text-amber-700">days</span>
                </p>
                <p className="text-[10px] text-amber-700/80 mt-0.5 font-medium">First clock-in past shift grace</p>
              </div>

              <div 
                onClick={() => setMonthlyDetailTab('early')}
                className={`p-3.5 rounded-xl border transition cursor-pointer ${
                  monthlyDetailTab === 'early'
                    ? 'bg-purple-50/90 border-purple-300 ring-2 ring-purple-400/30'
                    : 'bg-purple-50/40 border-purple-200/60 hover:bg-purple-50/70'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-purple-800">Early Goings</span>
                  <Clock size={15} className="text-purple-600" />
                </div>
                <p className="text-2xl font-black text-purple-900 mt-1">
                  {selectedEmployeeMonthlyDetails.early_goings_count ?? 0} <span className="text-xs font-medium text-purple-700">days</span>
                </p>
                <p className="text-[10px] text-purple-700/80 mt-0.5 font-medium">Clock-out before shift end</p>
              </div>

              <div 
                onClick={() => setMonthlyDetailTab('nine_hours')}
                className={`p-3.5 rounded-xl border transition cursor-pointer ${
                  monthlyDetailTab === 'nine_hours'
                    ? 'bg-emerald-50/90 border-emerald-300 ring-2 ring-emerald-400/30'
                    : 'bg-emerald-50/40 border-emerald-200/60 hover:bg-emerald-50/70'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-800">Completed 8 Hours</span>
                  <CheckCircle2 size={15} className="text-emerald-600" />
                </div>
                <p className="text-2xl font-black text-emerald-900 mt-1">
                  {selectedEmployeeMonthlyDetails.completed_8_hours_count ?? selectedEmployeeMonthlyDetails.completed_9_hours_count} <span className="text-xs font-medium text-emerald-700">days</span>
                </p>
                <p className="text-[10px] text-emerald-700/80 mt-0.5 font-medium">&ge; 8 hours tracked work time</p>
              </div>

              <div 
                onClick={() => setMonthlyDetailTab('all')}
                className={`p-3.5 rounded-xl border transition cursor-pointer ${
                  monthlyDetailTab === 'all'
                    ? 'bg-indigo-50/90 border-indigo-300 ring-2 ring-indigo-400/30'
                    : 'bg-indigo-50/40 border-indigo-200/60 hover:bg-indigo-50/70'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-indigo-800">Total Days Worked</span>
                  <Calendar size={15} className="text-indigo-600" />
                </div>
                <p className="text-2xl font-black text-indigo-900 mt-1">
                  {selectedEmployeeMonthlyDetails.total_days_worked} <span className="text-xs font-medium text-indigo-700">days</span>
                </p>
                <p className="text-[10px] text-indigo-700/80 mt-0.5 font-medium">Days with recorded work</p>
              </div>
            </div>

            {/* Filter Tabs */}
            <div className="flex items-center gap-2 border-b border-slate-200/80 pb-2 mb-3 flex-wrap">
              <button
                onClick={() => setMonthlyDetailTab('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  monthlyDetailTab === 'all'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                All Worked Days ({selectedEmployeeMonthlyDetails.total_days_worked})
              </button>
              <button
                onClick={() => setMonthlyDetailTab('late')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                  monthlyDetailTab === 'late'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <span>Late Arrivals</span>
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${monthlyDetailTab === 'late' ? 'bg-amber-700 text-white' : 'bg-amber-100 text-amber-800'}`}>
                  {selectedEmployeeMonthlyDetails.late_arrivals_count}
                </span>
              </button>
              <button
                onClick={() => setMonthlyDetailTab('early')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                  monthlyDetailTab === 'early'
                    ? 'bg-purple-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <span>Early Goings</span>
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${monthlyDetailTab === 'early' ? 'bg-purple-700 text-white' : 'bg-purple-100 text-purple-800'}`}>
                  {selectedEmployeeMonthlyDetails.early_goings_count ?? 0}
                </span>
              </button>
              <button
                onClick={() => setMonthlyDetailTab('nine_hours')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                  monthlyDetailTab === 'nine_hours'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <span>8 Hours Completed</span>
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${monthlyDetailTab === 'nine_hours' ? 'bg-emerald-700 text-white' : 'bg-emerald-100 text-emerald-800'}`}>
                  {selectedEmployeeMonthlyDetails.completed_8_hours_count ?? selectedEmployeeMonthlyDetails.completed_9_hours_count}
                </span>
              </button>
            </div>

            {/* Breakdown Table */}
            <div className="clay-table-container overflow-y-auto flex-1 min-h-[220px]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50/95 backdrop-blur-xs z-10">
                  <tr className="border-b border-slate-200/80">
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Date</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Assigned Shift</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Actual Clock-in</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Actual Clock-out</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Shift End</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Work Time</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider text-center">Early Departure / Status</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider text-center">8h Met</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 uppercase tracking-wider">Source / Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEmployeeDetailDays.map((d: any) => (
                    <tr key={d.date} className="hover:bg-slate-50/60 transition">
                      <td className="py-3 px-3 font-semibold text-slate-800 whitespace-nowrap">
                        {(() => {
                          try {
                            const [y, m, day] = d.date.split('-').map(Number);
                            const dt = new Date(y, m - 1, day);
                            return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', weekday: 'short' });
                          } catch {
                            return d.date;
                          }
                        })()}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-600 font-medium whitespace-nowrap">
                        {d.shift_display || formatShiftSlot(selectedEmployeeMonthlyDetails.slot_in_time, selectedEmployeeMonthlyDetails.slot_out_time)}
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-700 whitespace-nowrap">
                        {d.first_clock_in || '-'}
                      </td>
                      <td className="py-3 px-3 font-mono whitespace-nowrap">
                        {d.final_clock_out === 'Working' ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Working
                          </span>
                        ) : d.final_clock_out === 'On Break' ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                            On Break
                          </span>
                        ) : (
                          <span className={d.is_early_going ? 'font-bold text-purple-700' : 'text-slate-700'}>
                            {d.final_clock_out || '-'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                        {d.expected_shift_end_display || d.expected_shift_end || '-'}
                      </td>
                      <td className="py-3 px-3 font-bold text-indigo-700 font-mono whitespace-nowrap">
                        {d.work_duration_formatted || d.counted_work_formatted || '-'}
                      </td>
                      <td className="py-3 px-3 text-center">
                        <div className="flex flex-col items-center gap-1">
                          {d.is_late ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                              {d.late_minutes ? `Late (${d.late_minutes}m)` : 'Late'}
                            </span>
                          ) : d.has_record ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              On Time
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                          {d.is_early_going && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                              Early ({d.early_going_duration_formatted && d.early_going_duration_formatted !== '-' ? d.early_going_duration_formatted : `${d.early_going_minutes}m`})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center">
                        {(d.completed_8_hours ?? d.completed_9_hours) ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                            Yes
                          </span>
                        ) : d.has_record ? (
                          <span className="text-slate-400 font-medium">No</span>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-600 text-xs">
                        <div className="flex flex-col gap-0.5">
                          {d.clock_out_source_label && d.clock_out_source_label !== '-' && (
                            <span className={`inline-block w-fit px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              d.clock_out_source && ['auto_cutoff', 'scheduler', 'past_cutoff_sync'].includes(d.clock_out_source)
                                ? 'bg-slate-100 text-slate-600 border border-slate-200'
                                : d.is_early_going
                                ? 'bg-purple-50 text-purple-700 border border-purple-200'
                                : d.needs_manual_review
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {d.clock_out_source_label}
                            </span>
                          )}
                          {d.remarks && (
                            <span className="text-[10px] text-slate-500">
                              {d.remarks}
                            </span>
                          )}
                          {(!d.clock_out_source_label || d.clock_out_source_label === '-') && !d.remarks && (
                            <span className="text-slate-400">-</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredEmployeeDetailDays.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-400">
                        <Calendar size={24} className="mx-auto mb-1 text-slate-300" />
                        <p className="font-semibold text-slate-600 text-xs">No days match this filter for {adminMonthlyAttendanceData?.month_name}.</p>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between pt-3 mt-2 border-t border-slate-200 text-xs text-slate-400">
              <span>Timezone: Asia/Kolkata (IST)</span>
              <button
                type="button"
                onClick={() => setShowEmployeeMonthlyModal(false)}
                className="clay-btn clay-btn-secondary px-4 py-1.5 text-xs font-bold text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADMIN TIME CORRECTION MODAL */}
      {showCorrectionModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog max-w-md w-full p-6 sm:p-8">
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-bold text-slate-900">Employee Time Correction</h3>
              <button
                onClick={() => setShowCorrectionModal(false)}
                className="clay-btn clay-btn-secondary p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-xs text-slate-500 font-medium mb-4">
              Authorized supervisor override for employee clock timestamps.
            </p>

            <form onSubmit={handleApplyCorrection} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Target Event ID</label>
                <input
                  type="text"
                  placeholder="Event UUID"
                  value={correctionForm.event_id}
                  onChange={(e) => setCorrectionForm({ ...correctionForm, event_id: e.target.value })}
                  required
                  className="clay-input w-full text-sm font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Corrected Event</label>
                  <select
                    value={correctionForm.new_event_type}
                    onChange={(e) => setCorrectionForm({ ...correctionForm, new_event_type: e.target.value })}
                    className="clay-input w-full text-sm"
                  >
                    <option value="START_WORK">START_WORK</option>
                    <option value="START_BREAK">START_BREAK</option>
                    <option value="RESUME_WORK">RESUME_WORK</option>
                    <option value="END_WORK">END_WORK</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Corrected Timestamp</label>
                  <input
                    type="datetime-local"
                    value={correctionForm.new_timestamp}
                    onChange={(e) => setCorrectionForm({ ...correctionForm, new_timestamp: e.target.value })}
                    className="clay-input w-full text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-rose-700 mb-1">
                  Reason for Correction * (Mandatory for audit trail)
                </label>
                <textarea
                  placeholder="Describe why this correction is necessary (e.g. employee forgot to clock out)..."
                  value={correctionForm.reason}
                  onChange={(e) => setCorrectionForm({ ...correctionForm, reason: e.target.value })}
                  required
                  rows={3}
                  className="clay-input w-full text-sm"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCorrectionModal(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="clay-btn clay-btn-danger px-4 py-2 text-xs font-bold"
                >
                  Apply Correction
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* GENERATE INVITATION MODAL */}
      {showCreateInviteModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog max-w-md w-full p-6 sm:p-8">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl clay-inset-well flex items-center justify-center text-blue-600">
                  <KeyRound size={18} />
                </div>
                <h3 className="text-lg font-bold text-slate-900">Generate Invitation</h3>
              </div>
              <button
                onClick={() => setShowCreateInviteModal(false)}
                className="clay-btn clay-btn-secondary p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-xs text-slate-500 font-medium mb-5">
              Create a single-use onboarding invitation code or link for private employee registration.
            </p>

            <form onSubmit={handleCreateInvitation} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Recipient Work Email <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  type="email"
                  placeholder="employee@knowletive.com"
                  value={inviteFormData.recipient_email}
                  onChange={(e) => setInviteFormData({ ...inviteFormData, recipient_email: e.target.value })}
                  className="clay-input w-full text-sm placeholder-slate-400"
                />
                <p className="text-[11px] text-slate-500 mt-1">If specified, only this email address can redeem the code.</p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Expiration
                  </label>
                  <select
                    value={inviteFormData.days_valid}
                    onChange={(e) => setInviteFormData({ ...inviteFormData, days_valid: Number(e.target.value) })}
                    className="clay-input w-full text-sm"
                  >
                    <option value={1}>1 Day</option>
                    <option value={3}>3 Days</option>
                    <option value={7}>7 Days (Default)</option>
                    <option value={14}>14 Days</option>
                    <option value={30}>30 Days</option>
                    <option value={0}>No Expiry</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Custom Code <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Auto-generate"
                    value={inviteFormData.code}
                    onChange={(e) => setInviteFormData({ ...inviteFormData, code: e.target.value.toUpperCase() })}
                    className="clay-input w-full text-sm placeholder-slate-400 font-mono uppercase"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Notes / Department <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. For Q4 engineering hires"
                  value={inviteFormData.notes}
                  onChange={(e) => setInviteFormData({ ...inviteFormData, notes: e.target.value })}
                  className="clay-input w-full text-sm placeholder-slate-400"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setShowCreateInviteModal(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="clay-btn clay-btn-primary px-4 py-2 text-xs font-bold"
                >
                  Generate Invitation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
