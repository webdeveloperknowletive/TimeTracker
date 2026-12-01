import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Play, Pause, LogOut, CheckCircle, Bell,
  Calendar, Info, AlertTriangle, ShieldCheck,
  Plus, Check, ArrowRight,
  Clock, Shield, X, Coffee,
  CheckCircle2, Briefcase, ListTodo,
  MessageSquare, Download, Puzzle,
  ChevronLeft, ChevronRight, AlertCircle
} from 'lucide-react';
import { format, parseISO } from 'date-fns';
import api from '../lib/api';
import TaskNameSelector from '../components/TaskNameSelector';

import { formatDigitalDuration, formatDisplayDate, formatHumanReadableDuration } from '../utils/formatters';

function formatReadableTime(isoStr: string | null): string {
  if (!isoStr) return '--:--';
  try {
    return format(parseISO(isoStr), 'hh:mm a');
  } catch {
    return isoStr;
  }
}

function getTodayIsoDate(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function Tracker() {
  const [status, setStatus] = useState<string>('Not Started');
  const [, setEvents] = useState<any[]>([]);
  const [serverTotalWork, setServerTotalWork] = useState<number>(0);
  const [serverTotalBreak, setServerTotalBreak] = useState<number>(0);
  const [serverTotalWorkBase, setServerTotalWorkBase] = useState<number>(0);
  const [serverTotalBreakBase, setServerTotalBreakBase] = useState<number>(0);
  const [currentSegmentStart, setCurrentSegmentStart] = useState<string | null>(null);
  const [startTime, setStartTime] = useState<string | null>(null);
  const [endTime, setEndTime] = useState<string | null>(null);
  const [officeSettings, setOfficeSettings] = useState<any>({ work_start_time: '10:00', work_end_time: '19:00' });
  const [shiftStartIst, setShiftStartIst] = useState<string | null>(null);
  const [shiftEndIst, setShiftEndIst] = useState<string | null>(null);
  const [shiftDisplay, setShiftDisplay] = useState<string>('10:00 AM – 07:00 PM');
  const [graceMinutes, setGraceMinutes] = useState<number>(5);
  const [graceCutoffIst, setGraceCutoffIst] = useState<string | null>(null);
  const [requiredWorkSeconds, setRequiredWorkSeconds] = useState<number>(8 * 3600);
  const [breakAllowanceSeconds, setBreakAllowanceSeconds] = useState<number>(3600);
  
  // Real-time mutually exclusive timers (calculated from timestamps)
  const [elapsedWork, setElapsedWork] = useState<number>(0);
  const [elapsedBreak, setElapsedBreak] = useState<number>(0);
  const [elapsedTotalDay, setElapsedTotalDay] = useState<number>(0);
  const [shiftCountdownSeconds, setShiftCountdownSeconds] = useState<number>(0);
  const [loadingAction, setLoadingAction] = useState<boolean>(false);
  const [showEndModal, setShowEndModal] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');
  const [reminderDismissed, setReminderDismissed] = useState<boolean>(false);
  const [showExtensionModal, setShowExtensionModal] = useState<boolean>(false);
  const [showExtensionBanner, setShowExtensionBanner] = useState<boolean>(true);
  const [notificationEnabled, setNotificationEnabled] = useState<boolean>(
    typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted'
  );

  // Time-wise Task Logging State
  const [selectedTaskDate] = useState<string>(getTodayIsoDate());
  const [dailyTasks, setDailyTasks] = useState<any[]>([]);
  const [activeTask, setActiveTask] = useState<any | null>(null);
  const [activeTaskElapsed, setActiveTaskElapsed] = useState<number>(0);
  const [projectBreakdown, setProjectBreakdown] = useState<any[]>([]);
  const [loadingTasks, setLoadingTasks] = useState<boolean>(false);
  const [taskFilterProject, setTaskFilterProject] = useState<string>('');
  const serverSkewMsRef = useRef<number>(0);

  // Synchronized live sum of all tasks for today
  const liveTotalTaskSeconds = useMemo(() => {
    let sumSec = 0;
    const activeTaskId = activeTask?.task_log_id || activeTask?.task_id;
    for (const t of dailyTasks) {
      if ((t.task_log_id && t.task_log_id === activeTaskId) || t.is_running) {
        sumSec += activeTaskElapsed;
      } else {
        sumSec += (t.duration_seconds || 0);
      }
    }
    return sumSec;
  }, [dailyTasks, activeTask, activeTaskElapsed]);

  // Modals for Task Management
  const [showStartWorkdayPrompt, setShowStartWorkdayPrompt] = useState<boolean>(false);
  const [showNewTaskModal, setShowNewTaskModal] = useState<boolean>(false);
  const [showEditTaskModal, setShowEditTaskModal] = useState<boolean>(false);
  const [editingTask, setEditingTask] = useState<any | null>(null);

  // Progress Note Modal
  const [loggingOut, setLoggingOut] = useState<boolean>(false);
  const [showNoteModal, setShowNoteModal] = useState<boolean>(false);
  const [noteTargetTaskId, setNoteTargetTaskId] = useState<string>('');
  const [noteContent, setNoteContent] = useState<string>('');

  // Project Suggestions
  const [existingProjects, setExistingProjects] = useState<any[]>([]);

  // Monthly Attendance Summary State
  const [attendanceMonth, setAttendanceMonth] = useState<number>(new Date().getMonth() + 1);
  const [attendanceYear, setAttendanceYear] = useState<number>(new Date().getFullYear());
  const [monthlyAttendance, setMonthlyAttendance] = useState<{
    year: number;
    month: number;
    month_name: string;
    late_arrivals_count: number;
    completed_9_hours_count: number;
    completed_8_hours_count?: number;
    total_days_worked: number;
    days: Array<{
      date: string;
      date_formatted: string;
      day_of_week: string;
      first_clock_in: string;
      first_clock_in_short: string;
      first_clock_in_iso: string | null;
      counted_work_seconds: number;
      counted_work_formatted: string;
      counted_work_digital: string;
      is_late: boolean;
      completed_9_hours: boolean;
      completed_8_hours?: boolean;
      has_record: boolean;
      is_today: boolean;
      attendance_result: string;
      grace_cutoff_display?: string;
      shift_display?: string;
    }>;
  } | null>(null);
  const [loadingMonthlyAttendance, setLoadingMonthlyAttendance] = useState<boolean>(false);
  const [attendanceModalTab, setAttendanceModalTab] = useState<'late' | 'nine_hours' | 'all'>('late');
  const [showAttendanceModal, setShowAttendanceModal] = useState<boolean>(false);

  const fetchMonthlyAttendance = useCallback(async (yr?: number, mth?: number) => {
    try {
      setLoadingMonthlyAttendance(true);
      const targetYear = yr ?? attendanceYear;
      const targetMonth = mth ?? attendanceMonth;
      const res = await api.get(`/attendance/monthly-summary/?year=${targetYear}&month=${targetMonth}`);
      setMonthlyAttendance(res.data);
    } catch (err) {
      console.error('Failed to load monthly attendance summary', err);
    } finally {
      setLoadingMonthlyAttendance(false);
    }
  }, [attendanceYear, attendanceMonth]);

  const handlePrevAttendanceMonth = () => {
    let newM = attendanceMonth - 1;
    let newY = attendanceYear;
    if (newM < 1) {
      newM = 12;
      newY -= 1;
    }
    setAttendanceMonth(newM);
    setAttendanceYear(newY);
    fetchMonthlyAttendance(newY, newM);
  };

  const handleNextAttendanceMonth = () => {
    let newM = attendanceMonth + 1;
    let newY = attendanceYear;
    if (newM > 12) {
      newM = 1;
      newY += 1;
    }
    setAttendanceMonth(newM);
    setAttendanceYear(newY);
    fetchMonthlyAttendance(newY, newM);
  };

  const handleOpenAttendanceModal = (tab: 'late' | 'nine_hours' | 'all') => {
    setAttendanceModalTab(tab);
    setShowAttendanceModal(true);
  };

  const filteredAttendanceDays = useMemo(() => {
    if (!monthlyAttendance) return [];
    if (attendanceModalTab === 'late') {
      return monthlyAttendance.days.filter((d) => d.is_late);
    }
    if (attendanceModalTab === 'nine_hours') {
      return monthlyAttendance.days.filter((d) => d.completed_9_hours);
    }
    return monthlyAttendance.days;
  }, [monthlyAttendance, attendanceModalTab]);


  const [projectModules, setProjectModules] = useState<Array<{ module_id: string; name: string }>>([]);

  const fetchModulesForProject = async (projectName: string) => {
    const trimmed = projectName.trim();
    if (!trimmed) {
      setProjectModules([]);
      return;
    }
    try {
      const res = await api.get(`/projects/modules/?project_name=${encodeURIComponent(trimmed)}`);
      if (Array.isArray(res.data?.modules)) {
        setProjectModules(res.data.modules);
      }
    } catch {
      setProjectModules([]);
    }
  };

  // Load saved project status when entering/selecting a project
  const handleProjectNameChange = async (name: string) => {
    setTaskForm((prev) => ({ ...prev, project_name: name }));
    const trimmed = name.trim();
    if (!trimmed) {
      setTaskForm((prev) => ({ ...prev, project_status: 'JUST_STARTED' }));
      setProjectModules([]);
      return;
    }
    fetchModulesForProject(trimmed);
    try {
      const res = await api.get(`/employee/project-status/?project_name=${encodeURIComponent(trimmed)}`);
      if (res.data && res.data.status) {
        setTaskForm((prev) => (prev.project_name.trim().toLowerCase() === trimmed.toLowerCase() ? { ...prev, project_status: res.data.status } : prev));
      }
    } catch {}
  };

  // Form states
  interface TaskFormData {
    project_name: string;
    module_name: string;
    task_name: string;
    description: string;
    project_status: string;
    project_task_id?: string;
  }

  const [taskForm, setTaskForm] = useState<TaskFormData>({
    project_name: '',
    module_name: '',
    task_name: '',
    description: '',
    project_status: 'JUST_STARTED',
    project_task_id: ''
  });

  const [editTaskForm, setEditTaskForm] = useState({
    project_name: '',
    module_name: '',
    task_name: '',
    description: '',
    project_status: 'JUST_STARTED'
  });

  const navigate = useNavigate();
  const user = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('user') || '{}');
    } catch {
      return {};
    }
  }, []);

  const isAdmin = user.role === 'ADMIN';



  useEffect(() => {
    if (isAdmin) {
      navigate('/admin', { replace: true });
    }
  }, [isAdmin, navigate]);



  const fetchStatus = async () => {
    try {
      const res = await api.get('/tracker/status/');
      const data = res.data;
      if (data.server_time) {
        const sTime = new Date(data.server_time).getTime();
        if (!isNaN(sTime)) {
          serverSkewMsRef.current = Date.now() - sTime;
        }
      }
      setStatus(data.status);
      setEvents(data.today_events || []);
      setServerTotalWork(data.total_work_seconds || 0);
      setServerTotalBreak(data.total_break_seconds || 0);
      setServerTotalWorkBase(data.completed_work_seconds ?? data.total_work_seconds ?? 0);
      setServerTotalBreakBase(data.completed_break_seconds ?? data.total_break_seconds ?? 0);
      setCurrentSegmentStart(data.current_segment_start);
      setStartTime(data.start_time);
      setEndTime(data.end_time);
      if (data.active_task) {
        setActiveTask(data.active_task);
      } else {
        setActiveTask(null);
      }
      if (data.settings) setOfficeSettings(data.settings);
      if (data.shift_start_ist) setShiftStartIst(data.shift_start_ist);
      if (data.shift_end_ist) setShiftEndIst(data.shift_end_ist);
      if (data.shift_display) setShiftDisplay(data.shift_display);
      if (typeof data.grace_minutes === 'number') setGraceMinutes(data.grace_minutes);
      if (data.grace_cutoff_ist) setGraceCutoffIst(data.grace_cutoff_ist);
      if (typeof data.required_work_seconds === 'number') setRequiredWorkSeconds(data.required_work_seconds);
      if (typeof data.break_allowance_seconds === 'number') setBreakAllowanceSeconds(data.break_allowance_seconds);
      try {
        const meRes = await api.get('/auth/me/');
        if (meRes.data?.user) {
          const freshUser = meRes.data.user;
          localStorage.setItem('user', JSON.stringify({ ...user, ...freshUser }));
          setEmployeeInfo((prev: any) => ({
            ...prev,
            designation: freshUser.designation,
            department: freshUser.department
          }));
        }
      } catch {}
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Unable to sync with server.');
    }
  };

  const [employeeInfo, setEmployeeInfo] = useState<any>(null);

  const currentJobFunction = useMemo(() => {
    return (
      employeeInfo?.designation ||
      user?.designation ||
      employeeInfo?.department ||
      user?.department ||
      ''
    );
  }, [employeeInfo, user]);

  const fetchDailyTasks = async (dateStr?: string, projectFilter?: string) => {
    const targetDate = dateStr || selectedTaskDate;
    const proj = projectFilter !== undefined ? projectFilter : taskFilterProject;
    setLoadingTasks(true);
    try {
      const params = new URLSearchParams();
      params.append('date', targetDate);
      if (proj && proj.trim()) {
        params.append('project', proj.trim());
      }
      const res = await api.get(`/tasks/daily/?${params.toString()}`);
      const data = res.data;
      if (data.server_time) {
        const sTime = new Date(data.server_time).getTime();
        if (!isNaN(sTime)) {
          serverSkewMsRef.current = Date.now() - sTime;
        }
      }
      if (data.employee) {
        setEmployeeInfo((prev: any) => ({
          ...prev,
          ...data.employee,
          designation: data.employee.designation || prev?.designation || user?.designation || '',
          department: data.employee.department || prev?.department || user?.department || ''
        }));
        if (data.employee.employee_id && !user.employee_id) {
          const updatedUser = { ...user, employee_id: data.employee.employee_id };
          localStorage.setItem('user', JSON.stringify(updatedUser));
        }
      }
      setDailyTasks(data.tasks || []);
      setActiveTask(data.active_task || null);
      setProjectBreakdown(data.project_breakdown || []);
    } catch (err: any) {
      console.error('Failed to load tasks', err);
    } finally {
      setLoadingTasks(false);
    }
  };

  const fetchProjectSuggestions = async () => {
    try {
      const res = await api.get('/projects/');
      setExistingProjects(res.data.projects || []);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    fetchStatus();
    fetchDailyTasks(selectedTaskDate, taskFilterProject);
    fetchProjectSuggestions();
    fetchMonthlyAttendance();
    const syncInterval = setInterval(() => {
      if (document.hidden) return; // Pause sync polling when tab is hidden
      fetchStatus();
      fetchDailyTasks(selectedTaskDate, taskFilterProject);
      fetchMonthlyAttendance();
    }, 30000);
    return () => clearInterval(syncInterval);
  }, [selectedTaskDate, taskFilterProject, fetchMonthlyAttendance]);

  // Single Unified Central Tracker Timer (MUTUALLY EXCLUSIVE)
  // At any moment, ONLY ONE timer runs: Work/Task timer OR Break timer. NEVER BOTH.
  // Enforces the employee's dynamic shift cutoff (`shift_end_ist`): timer stops at cutoff and reconciles with server.
  useEffect(() => {
    let reconciledForCutoff = false;

    const tick = () => {
      const nowMs = Date.now() - serverSkewMsRef.current;

      // Resolve the active shift cutoff in UTC ms from backend `shift_end_ist`,
      // falling back to today's default 7:00 PM IST (13:30:00 UTC) until initial status loads.
      let cutoffUtcMs: number;
      const parsedShiftEndMs = shiftEndIst ? new Date(shiftEndIst).getTime() : NaN;
      if (!isNaN(parsedShiftEndMs)) {
        cutoffUtcMs = parsedShiftEndMs;
      } else {
        const nowIstDate = new Date(nowMs + 19800000);
        const y = nowIstDate.getUTCFullYear();
        const m = nowIstDate.getUTCMonth();
        const d = nowIstDate.getUTCDate();
        cutoffUtcMs = Date.UTC(y, m, d, 13, 30, 0);
      }

      // Clamp live time to employee's shift cutoff so timers stop immediately
      const effectiveNowMs = Math.min(nowMs, cutoffUtcMs);
      const isPastCutoff = nowMs >= cutoffUtcMs;
      setShiftCountdownSeconds(Math.max(0, Math.floor((cutoffUtcMs - nowMs) / 1000)));

      // Reconcile with server once cutoff is reached
      if (isPastCutoff && (status === 'Working' || status === 'On Break') && !reconciledForCutoff) {
        reconciledForCutoff = true;
        fetchStatus();
        fetchDailyTasks();
      }

      // Calculate TOTAL DAY TIME (includes breaks)
      if (startTime && status !== 'Not Started') {
        const startMs = new Date(startTime).getTime();
        if (status === 'Ended' && endTime) {
          const endMs = new Date(endTime).getTime();
          setElapsedTotalDay(Math.max(0, Math.floor((endMs - startMs) / 1000)));
        } else {
          setElapsedTotalDay(Math.max(0, Math.floor((effectiveNowMs - startMs) / 1000)));
        }
      } else {
        setElapsedTotalDay(0);
      }

      if (status === 'Working') {
        // CASE 1 & 3: WORKING
        // 1. Working time actively increases from anchor
        let activeWorkSec = serverTotalWorkBase;
        const segAnchor = currentSegmentStart || startTime;
        if (segAnchor) {
          const segStartMs = new Date(segAnchor).getTime();
          const extraSec = Math.max(0, Math.floor((effectiveNowMs - segStartMs) / 1000));
          activeWorkSec = serverTotalWorkBase + extraSec;
        } else {
          activeWorkSec = serverTotalWork;
        }
        setElapsedWork(activeWorkSec);

        // 2. Break time is STRICTLY FROZEN
        setElapsedBreak(serverTotalBreak);

        // 3. Active task timer increases without double counting
        if (activeTask && activeTask.status === 'IN_PROGRESS') {
          const segAnchor = activeTask.current_segment_start || activeTask.start_time;
          let openSegSec = 0;
          if (segAnchor) {
            const segStartMs = new Date(segAnchor).getTime();
            openSegSec = Math.max(0, Math.floor((effectiveNowMs - segStartMs) / 1000));
          }
          const closedBaseSec = activeTask.closed_duration_seconds ?? activeTask.duration_seconds_base ?? 0;
          setActiveTaskElapsed(closedBaseSec + openSegSec);
        } else if (activeTask) {
          const closedBaseSec = activeTask.closed_duration_seconds ?? activeTask.duration_seconds_base ?? activeTask.duration_seconds ?? 0;
          setActiveTaskElapsed(closedBaseSec);
        } else {
          setActiveTaskElapsed(0);
        }
      } else if (status === 'On Break') {
        // CASE 2: ON BREAK
        // 1. Break time actively increases from anchor
        let activeBreakSec = serverTotalBreak;
        if (currentSegmentStart) {
          const segStartMs = new Date(currentSegmentStart).getTime();
          const extraSec = Math.max(0, Math.floor((effectiveNowMs - segStartMs) / 1000));
          activeBreakSec = serverTotalBreakBase + extraSec;
        }
        setElapsedBreak(activeBreakSec);

        // 2. Work time is STRICTLY FROZEN
        setElapsedWork(serverTotalWork);

        // 3. Active task timer is STRICTLY FROZEN at its accumulated work duration
        if (activeTask) {
          const closedBaseSec = activeTask.closed_duration_seconds ?? activeTask.duration_seconds_base ?? activeTask.duration_seconds ?? 0;
          setActiveTaskElapsed(closedBaseSec);
        } else {
          setActiveTaskElapsed(0);
        }
      } else {
        // IDLE ('Not Started' or 'Ended')
        setElapsedWork(status === 'Ended' ? serverTotalWork : 0);
        setElapsedBreak(serverTotalBreak);
        setActiveTaskElapsed(0);
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [status, currentSegmentStart, serverTotalWorkBase, serverTotalBreakBase, serverTotalWork, serverTotalBreak, activeTask, startTime, endTime, shiftEndIst]);

  const handleAction = async (action: string) => {
    if (action === 'END_WORK' && !showEndModal) {
      setShowEndModal(true);
      return;
    }

    setLoadingAction(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      await api.post('/tracker/action/', { action, source: 'web' });
      setShowEndModal(false);
      await fetchStatus();
      await fetchDailyTasks();
      await fetchMonthlyAttendance();
      
      if (action === 'START_WORK') setSuccessMsg('Workday started successfully.');
      else if (action === 'START_BREAK') setSuccessMsg('Break started. Enjoy your break!');
      else if (action === 'RESUME_WORK') setSuccessMsg('Work resumed.');
      else if (action === 'END_WORK') setSuccessMsg('Workday ended. Have a great evening!');
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Action failed. Please retry.');
    } finally {
      setLoadingAction(false);
    }
  };

  // Start Workday with first task prompt
  const handleStartWorkdayClick = () => {
    setTaskForm({
      project_name: '',
      module_name: '',
      task_name: '',
      description: '',
      project_status: 'JUST_STARTED',
      project_task_id: ''
    });
    setProjectModules([]);
    fetchProjectSuggestions();
    setShowStartWorkdayPrompt(true);
  };

  const submitStartWorkdayWithTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskForm.project_name.trim() || !taskForm.task_name.trim()) {
      setErrorMsg('Please enter both Project Name and Task Name to start.');
      return;
    }

    setLoadingAction(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      await api.post('/tracker/action/', { action: 'START_WORK', source: 'web' });
      await api.post('/tasks/start/', {
        project_name: taskForm.project_name.trim(),
        module_name: taskForm.module_name.trim(),
        task_name: taskForm.task_name.trim(),
        description: taskForm.description.trim(),
        project_status: taskForm.project_status,
        project_task_id: taskForm.project_task_id || undefined
      });

      setShowStartWorkdayPrompt(false);
      setSuccessMsg('Workday and initial task started successfully.');
      setTimeout(() => setSuccessMsg(''), 4000);
      await fetchStatus();
      await fetchDailyTasks();
      await fetchMonthlyAttendance();
      await fetchProjectSuggestions();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to start workday. Please retry.');
    } finally {
      setLoadingAction(false);
    }
  };

  // Start new task (or switch if a task was active)
  const handleStartNewTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loadingAction) return;
    if (!taskForm.project_name.trim() || !taskForm.task_name.trim()) {
      setErrorMsg('Project Name and Task Name are required.');
      return;
    }

    const wasSwitching = Boolean(activeTask);
    const prevTaskName = activeTask?.task_name;

    setLoadingAction(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      await api.post('/tasks/start/', {
        project_name: taskForm.project_name.trim(),
        module_name: taskForm.module_name.trim(),
        task_name: taskForm.task_name.trim(),
        description: taskForm.description.trim(),
        project_status: taskForm.project_status
      });
      setShowNewTaskModal(false);
      setTaskForm({ project_name: '', module_name: '', task_name: '', description: '', project_status: 'JUST_STARTED', project_task_id: '' });
      if (wasSwitching) {
        setSuccessMsg(`Switched from "${prevTaskName}" to "${taskForm.task_name.trim()}".`);
      } else {
        setSuccessMsg('Task started successfully.');
      }
      setTimeout(() => setSuccessMsg(''), 4000);
      await fetchStatus();
      await fetchDailyTasks();
      await fetchMonthlyAttendance();
      await fetchProjectSuggestions();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to start task.');
    } finally {
      setLoadingAction(false);
    }
  };

  // End active task (stops only task tracking; attendance continues)
  const handleEndActiveTask = async () => {
    if (!activeTask || loadingAction) return;
    setLoadingAction(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      await api.post('/tasks/end/', { 
        task_log_id: activeTask.task_log_id,
        is_completed: false 
      });
      setSuccessMsg(`Task "${activeTask.task_name}" ended. Attendance tracking continues.`);
      setTimeout(() => setSuccessMsg(''), 4000);
      await fetchStatus();
      await fetchDailyTasks();
      await fetchMonthlyAttendance();
      await fetchProjectSuggestions();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to end task.');
    } finally {
      setLoadingAction(false);
    }
  };

  // Explicitly complete a task from the list
  const handleCompleteTaskFromList = async (task: any) => {
    const pTaskId = task.project_task_id || task.task_id;
    setLoadingAction(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      if (pTaskId) {
        await api.post(`/project-tasks/${pTaskId}/complete/`);
      } else {
        await api.post('/tasks/end/', { task_log_id: task.task_log_id, is_completed: true });
      }
      setSuccessMsg(`Task "${task.task_name || task.title}" marked Completed.`);
      setTimeout(() => setSuccessMsg(''), 4000);
      await fetchStatus();
      await fetchDailyTasks();
      await fetchMonthlyAttendance();
      await fetchProjectSuggestions();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to complete task.');
    } finally {
      setLoadingAction(false);
    }
  };

  // Add progress note
  const handleAddNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteContent.trim() || !noteTargetTaskId) {
      setErrorMsg('Progress note content is required.');
      return;
    }
    setLoadingAction(true);
    setErrorMsg('');
    try {
      await api.post(`/project-tasks/${noteTargetTaskId}/note/`, {
        content: noteContent.trim()
      });
      setSuccessMsg('Progress note added successfully.');
      setShowNoteModal(false);
      setNoteContent('');
      setNoteTargetTaskId('');
      setTimeout(() => setSuccessMsg(''), 4000);
      await fetchDailyTasks();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to add progress note.');
    } finally {
      setLoadingAction(false);
    }
  };



  // Open Edit Task Modal
  const openEditModal = async (task: any) => {
    setEditingTask(task);
    const initialStatus = task.my_project_status || 'JUST_STARTED';
    setEditTaskForm({
      project_name: task.project_name,
      module_name: task.module_name && task.module_name !== 'Unassigned' ? task.module_name : '',
      task_name: task.task_name,
      description: task.description || '',
      project_status: initialStatus
    });
    fetchModulesForProject(task.project_name);
    setShowEditTaskModal(true);

    try {
      const res = await api.get(`/employee/project-status/?project_name=${encodeURIComponent(task.project_name)}`);
      if (res.data && res.data.status) {
        setEditTaskForm((prev) => ({ ...prev, project_status: res.data.status }));
      }
    } catch {}
  };

  // Submit Edit Task details
  const submitEditTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTask) return;
    if (!editTaskForm.project_name.trim() || !editTaskForm.task_name.trim()) {
      setErrorMsg('Project Name and Task Name cannot be blank.');
      return;
    }

    setLoadingAction(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      await api.patch(`/tasks/${editingTask.task_log_id}/`, {
        project_name: editTaskForm.project_name.trim(),
        module_name: editTaskForm.module_name.trim(),
        task_name: editTaskForm.task_name.trim(),
        description: editTaskForm.description.trim(),
        project_status: editTaskForm.project_status
      });

      if (editTaskForm.project_status) {
        await api.post('/employee/project-status/', {
          project_name: editTaskForm.project_name.trim(),
          status: editTaskForm.project_status
        });
      }
      setShowEditTaskModal(false);
      setEditingTask(null);
      setSuccessMsg('Task details updated.');
      setTimeout(() => setSuccessMsg(''), 4000);
      await fetchDailyTasks();
    } catch (err: any) {
      setErrorMsg(err.response?.data?.error || 'Failed to update task details.');
    } finally {
      setLoadingAction(false);
    }
  };

  const requestNotificationPermission = async () => {
    if ('Notification' in window) {
      const perm = await Notification.requestPermission();
      setNotificationEnabled(perm === 'granted');
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setErrorMsg('');
    try {
      await api.post('/auth/logout/');
    } catch (err: any) {
      console.warn('Backend logout warning:', err);
      // Only block sign-out if user is actively clocked in and server returned an explicit error
      if (err.response?.data?.error && (status === 'Working' || status === 'On Break')) {
        setErrorMsg(err.response.data.error);
        setLoggingOut(false);
        return;
      }
    } finally {
      // Clear active task and local cached credentials so user is never trapped
      setActiveTask(null);
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      setLoggingOut(false);
      navigate('/login');
    }
  };

  const OFFICE_REQUIRED_SECONDS = requiredWorkSeconds || 8 * 3600; // 8 hours (480 minutes) of dedicated work time
  const progressPercentage = Math.min(100, (elapsedWork / OFFICE_REQUIRED_SECONDS) * 100);
  const remainingSeconds = Math.max(0, OFFICE_REQUIRED_SECONDS - elapsedWork);
  const extraSeconds = Math.max(0, elapsedWork - OFFICE_REQUIRED_SECONDS);
  const is9HoursCompleted = elapsedWork >= OFFICE_REQUIRED_SECONDS;
  const is8HoursCompleted = is9HoursCompleted;

  const shiftEndDisplay = useMemo(() => {
    if (shiftEndIst) return formatReadableTime(shiftEndIst);
    if (officeSettings?.work_end_time) return officeSettings.work_end_time;
    return '07:00 PM';
  }, [shiftEndIst, officeSettings]);

  const graceCutoffDisplay = useMemo(() => {
    if (graceCutoffIst) return formatReadableTime(graceCutoffIst);
    if (shiftStartIst) return formatReadableTime(shiftStartIst);
    return '10:05 AM';
  }, [graceCutoffIst, shiftStartIst]);

  const isStartReminderActive = !reminderDismissed && status === 'Not Started';
  const isEndReminderActive = !reminderDismissed && (status === 'Working' || status === 'On Break');

  // Friendly theme colors based on workday status
  const statusTheme = useMemo(() => {
    switch (status) {
      case 'Working':
        return {
          pillBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
          dotBg: 'bg-emerald-500 ring-4 ring-emerald-100',
          cardGlow: 'border-emerald-200/90 shadow-xs',
          label: 'Working Now'
        };
      case 'On Break':
        return {
          pillBg: 'bg-amber-50 text-amber-700 border-amber-200',
          dotBg: 'bg-amber-500 ring-4 ring-amber-100',
          cardGlow: 'border-amber-200/90 shadow-xs',
          label: 'On Break'
        };
      case 'Ended':
        return {
          pillBg: 'bg-slate-100 text-slate-700 border-slate-200',
          dotBg: 'bg-slate-400',
          cardGlow: 'border-slate-200/80',
          label: 'Workday Ended'
        };
      default:
        return {
          pillBg: 'bg-blue-50 text-blue-700 border-blue-200',
          dotBg: 'bg-blue-500 ring-4 ring-blue-100',
          cardGlow: 'border-slate-200/80',
          label: 'Ready to Start'
        };
    }
  }, [status]);

  return (
    <div className="min-h-screen text-slate-800 flex flex-col font-sans">
      {/* 1. TOP NAVBAR (Glassmorphic) */}
      <header className="glass-nav sticky top-0 z-40 px-4 sm:px-8 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-500 to-indigo-700 flex items-center justify-center text-white shadow-[0_8px_16px_-4px_rgba(79,70,229,0.35),inset_1px_1px_2px_rgba(255,255,255,0.4)] border border-indigo-400/30">
            <Clock size={20} className="text-white drop-shadow-xs" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-base text-slate-900 tracking-tight">Knowletive</span>
              <span className="clay-pill clay-pill-indigo text-[10px]">
                Time Tracker
              </span>
            </div>
            <p className="text-[11px] text-slate-500 font-medium">Employee Workspace</p>
          </div>
        </div>

        {/* Right Navigation & Profile */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="hidden md:flex flex-col text-right pr-2 border-r border-slate-200/80">
            <div className="flex items-center gap-1.5 justify-end">
              <span className="text-xs font-bold text-slate-900 truncate max-w-[160px]">
                {user.name || user.username || user.email}
              </span>
              {(user.employee_id || employeeInfo?.employee_id) && (
                <span className="clay-pill clay-pill-indigo text-[10px] font-mono py-0 px-1.5">
                  {user.employee_id || employeeInfo?.employee_id}
                </span>
              )}
            </div>
            <span className="text-[11px] text-slate-500 font-medium">{user.department || 'Employee'}</span>
          </div>

          <button
            onClick={() => navigate('/timesheet')}
            className="clay-btn clay-btn-secondary px-3 py-2 text-xs font-semibold rounded-xl"
            title="Monthly Timesheet"
          >
            <Calendar size={14} className="text-indigo-600" />
            <span className="hidden sm:inline">Monthly Timesheet</span>
          </button>

          {isAdmin && (
            <button
              onClick={() => navigate('/admin')}
              className="clay-btn clay-btn-secondary px-3 py-2 text-xs font-semibold rounded-xl"
              title="Admin Console"
            >
              <Shield size={14} className="text-indigo-600" />
              <span className="hidden lg:inline">Admin Console</span>
            </button>
          )}

          <button
            onClick={() => setShowExtensionModal(true)}
            className="clay-btn clay-btn-secondary px-3 py-2 text-xs font-semibold rounded-xl"
            title="Download Chrome Extension for desktop tracking"
          >
            <Puzzle size={14} className="text-indigo-600" />
            <span className="hidden sm:inline">Extension</span>
          </button>

          <button
            onClick={requestNotificationPermission}
            title={notificationEnabled ? 'Notifications enabled' : 'Enable notifications'}
            className={`clay-btn p-2 rounded-xl transition ${
              notificationEnabled 
                ? 'clay-btn-primary !p-2' 
                : 'clay-btn-secondary !p-2'
            }`}
          >
            <Bell size={15} />
          </button>

          <button
            onClick={handleLogout}
            disabled={loggingOut}
            title="Sign Out"
            className="clay-btn clay-btn-secondary px-3 py-2 text-xs font-semibold rounded-xl hover:!text-rose-600 disabled:opacity-50"
          >
            <LogOut size={14} className={loggingOut ? "animate-spin" : ""} />
            <span className="hidden md:inline">{loggingOut ? "Signing Out..." : "Sign Out"}</span>
          </button>
        </div>
      </header>

      {/* 2. MAIN CONTAINER */}
      <main className="flex-1 w-full max-w-[1680px] mx-auto px-3.5 sm:px-6 lg:px-8 py-3.5 sm:py-4 flex flex-col lg:h-[calc(100vh-65px)] lg:overflow-hidden min-h-0">
        {/* Top Feedback & Reminder Banners */}
        <div className="shrink-0 space-y-2 mb-2.5">
          {/* Error Feedback Banner */}
          {errorMsg && (
            <div className="p-3 sm:p-3.5 bg-rose-50/90 border border-rose-200/90 rounded-2xl flex items-center justify-between gap-3 text-rose-900 text-xs shadow-xs animate-fadeIn">
              <div className="flex items-center gap-2.5">
                <AlertTriangle size={15} className="shrink-0 text-rose-600" />
                <span className="font-medium">{errorMsg}</span>
              </div>
              <button 
                onClick={() => setErrorMsg('')}
                className="p-1 text-rose-500 hover:text-rose-700 rounded-lg hover:bg-rose-100 transition"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Success Feedback Banner */}
          {successMsg && (
            <div className="p-3 sm:p-3.5 bg-emerald-50/90 border border-emerald-200/90 rounded-2xl flex items-center justify-between gap-3 text-emerald-900 text-xs shadow-xs animate-fadeIn">
              <div className="flex items-center gap-2.5">
                <CheckCircle size={15} className="shrink-0 text-emerald-600" />
                <span className="font-medium">{successMsg}</span>
              </div>
              <button 
                onClick={() => setSuccessMsg('')}
                className="p-1 text-emerald-600 hover:text-emerald-800 rounded-lg hover:bg-emerald-100 transition"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Office Hours Reminders */}
          {isStartReminderActive && (
            <div className="p-3 bg-amber-50/90 border border-amber-200/90 rounded-2xl flex items-center justify-between gap-3 text-amber-900 text-xs shadow-xs">
              <div className="flex items-center gap-2.5">
                <Info size={15} className="text-amber-600 shrink-0" />
                <span>Your assigned shift is <strong>{shiftDisplay} IST</strong> (Arrival grace period {graceMinutes}m through <strong>{graceCutoffDisplay} IST</strong>). Workday closes automatically at <strong>{shiftEndDisplay} IST</strong>.</span>
              </div>
              <button 
                onClick={() => setReminderDismissed(true)} 
                className="clay-btn clay-btn-secondary text-xs px-2.5 py-1 rounded-lg"
              >
                Dismiss
              </button>
            </div>
          )}

          {isEndReminderActive && (
            <div className="p-3 bg-sky-50/90 border border-sky-200/90 rounded-2xl flex items-center justify-between gap-3 text-sky-900 text-xs shadow-xs">
              <div className="flex items-center gap-2.5">
                <Info size={15} className="text-sky-600 shrink-0" />
                <span>Workday closes automatically at <strong>{shiftEndDisplay} IST</strong>. Any active attendance, tasks, and breaks will close at your shift cutoff ({shiftDisplay} IST).</span>
              </div>
              <button 
                onClick={() => setReminderDismissed(true)} 
                className="clay-btn clay-btn-secondary text-xs px-2.5 py-1 rounded-lg"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Quick Chrome Extension Download Banner */}
          {showExtensionBanner && (
            <div className="clay-card-flat px-3.5 py-2 sm:py-2.5 bg-gradient-to-r from-indigo-50/80 via-white to-sky-50/80 border border-indigo-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 rounded-2xl">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Puzzle size={16} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-bold text-slate-800">Knowletive Chrome Extension</p>
                    <span className="clay-pill clay-pill-indigo text-[9px] py-0 px-1.5 font-bold">v1.0.0</span>
                  </div>
                  <p className="text-[11px] text-slate-500 font-medium">
                    Track attendance and work sessions from any browser tab with centralized sync.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                <button
                  onClick={() => setShowExtensionModal(true)}
                  className="clay-btn clay-btn-secondary text-[11px] px-2.5 py-1.5 rounded-xl font-medium"
                >
                  How to Install
                </button>
                <a
                  href="/knowletive-extension.zip"
                  download="knowletive-extension.zip"
                  className="clay-btn clay-btn-primary text-[11px] px-2.5 py-1.5 rounded-xl font-semibold flex items-center gap-1.5 shadow-xs"
                >
                  <Download size={12} />
                  <span>Download Extension</span>
                </a>
                <button
                  onClick={() => setShowExtensionBanner(false)}
                  className="p-1 text-slate-400 hover:text-slate-600 rounded-lg transition ml-1"
                  title="Dismiss banner"
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ================================================================ */}
        {/* TWO-COLUMN DESKTOP GRID (Left 40% Attendance, Right 60% Tasks)   */}
        {/* ================================================================ */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-[minmax(380px,40%)_1fr] gap-4 lg:gap-5 min-h-0">
          
          {/* ============================================================== */}
          {/* LEFT COLUMN: Attendance, Metric Tiles & Current Task Controls   */}
          {/* ============================================================== */}
          <div className="flex flex-col gap-3.5 min-h-0 lg:overflow-y-auto lg:pr-1.5 custom-scrollbar">
            
            {/* WORKDAY ATTENDANCE CARD */}
            <div className="clay-card p-4 sm:p-5 relative flex flex-col justify-between">
              {/* Header Status & Verification Label */}
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200/60">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-0.5">Workday Attendance</p>
                  <div className="flex items-center gap-2.5">
                    <span className={`w-3 h-3 rounded-full ${statusTheme.dotBg}`} />
                    <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                      {status === 'Working' ? 'Working' :
                       status === 'On Break' ? 'On Break' :
                       status === 'Ended' ? 'Workday Completed' : 'Not Clocked In'}
                    </h2>
                  </div>
                </div>

                <div className="flex flex-col items-end gap-1 self-start sm:self-auto">
                  <div className="clay-pill clay-pill-neutral text-[10px] sm:text-xs py-0.5 px-2">
                    <ShieldCheck size={13} className="text-emerald-600" />
                    <span>Server-Verified Time (IST)</span>
                  </div>
                  <div className="clay-pill clay-pill-indigo text-[10px] py-0.5 px-2 font-mono font-semibold">
                    <Clock size={11} className="text-indigo-600" />
                    <span>Shift: {shiftDisplay} IST</span>
                  </div>
                </div>
              </div>

              {/* Shift Schedule & Countdown Strip */}
              <div className="mt-2.5 px-3 py-1.5 rounded-xl bg-slate-50/90 border border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                <span className="font-medium">
                  Required Work: <strong className="font-mono text-slate-800">08:00:00</strong> <span className="text-slate-400">({graceMinutes}m grace)</span>
                </span>
                <span className="font-medium">
                  {status === 'Ended' ? (
                    <span className="text-emerald-700 font-semibold">Workday Closed</span>
                  ) : shiftCountdownSeconds > 0 ? (
                    <>
                      Shift Ends In: <strong className="font-mono text-indigo-700">{formatDigitalDuration(shiftCountdownSeconds)}</strong>
                    </>
                  ) : (
                    <span className="text-amber-700 font-semibold">Shift Cutoff Reached ({shiftEndDisplay})</span>
                  )}
                </span>
              </div>

              {/* Central Digital Stopwatch */}
              <div className="text-center py-3 sm:py-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  {status === 'Ended' ? 'Workday Completed' : status === 'Not Started' ? 'Tracker Not Started' : 'Elapsed Attendance'}
                </p>
                <div className="font-mono text-3xl sm:text-4xl lg:text-4xl xl:text-5xl font-black tracking-tight text-slate-900 drop-shadow-xs">
                  {formatDigitalDuration(elapsedTotalDay)}
                </div>
                
                {/* Dedicated 8-Hour Work Progress vs Separate Break Timer */}
                {status !== 'Not Started' && (
                  <div className="mt-3 sm:mt-4 flex flex-col items-center">
                    <div className="w-full max-w-sm clay-inset-well h-2.5 mb-1.5 p-0.5 overflow-hidden flex items-center">
                      <div 
                        className={`h-full rounded-full transition-all duration-1000 shadow-xs ${is8HoursCompleted ? 'bg-gradient-to-r from-emerald-500 to-teal-500' : 'bg-gradient-to-r from-indigo-500 to-indigo-600'}`}
                        style={{ width: `${progressPercentage}%` }}
                      />
                    </div>
                    
                    {is8HoursCompleted ? (
                      <p className="text-xs text-emerald-700 font-bold flex items-center gap-1.5">
                        <CheckCircle2 size={14} /> Dedicated 8h Work Completed (Extra: {formatDigitalDuration(extraSeconds)})
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-500 font-medium flex items-center gap-1.5 flex-wrap justify-center">
                        <span>{progressPercentage.toFixed(1)}% of 08:00:00 work completed</span>
                        <span className="text-slate-300">•</span>
                        <span className="text-indigo-700 font-semibold">Remaining Work: {formatDigitalDuration(remainingSeconds)}</span>
                      </p>
                    )}
                    <p className="text-[10px] text-slate-400 font-medium mt-0.5">
                      Dedicated Work ({formatDigitalDuration(elapsedWork)} / 08:00:00) excludes breaks ({formatDigitalDuration(elapsedBreak)} / {formatDigitalDuration(breakAllowanceSeconds)} allotted)
                    </p>
                  </div>
                )}
              </div>

              {/* 4 Metric Tiles Strip with Claymorphic Depth */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5 my-2">
                <div className="clay-card-flat p-2.5 text-center">
                  <p className="text-[10px] text-slate-500 font-bold uppercase tracking-wider mb-0.5">Clock-In</p>
                  <p className="text-xs sm:text-sm font-bold font-mono text-slate-800">
                    {formatReadableTime(startTime)}
                  </p>
                </div>

                <div className={`clay-card-flat p-2.5 text-center transition ${status === 'Working' ? '!bg-emerald-50/70 !border-emerald-300/80 ring-2 ring-emerald-200/50' : ''}`}>
                  <div className="flex items-center justify-center gap-1 mb-0.5">
                    {status === 'Working' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />}
                    <p className={`text-[10px] font-bold uppercase tracking-wider truncate ${status === 'Working' ? 'text-emerald-800' : 'text-slate-500'}`}>
                      Work Time {status === 'On Break' ? '(Frozen)' : ''}
                    </p>
                  </div>
                  <p className={`text-xs sm:text-sm font-bold font-mono ${status === 'Working' ? 'text-emerald-700' : 'text-slate-700'}`}>
                    {formatDigitalDuration(elapsedWork)}
                  </p>
                </div>

                <div className={`clay-card-flat p-2.5 text-center transition ${status === 'On Break' ? '!bg-amber-50/70 !border-amber-300/80 ring-2 ring-amber-200/50' : ''}`}>
                  <div className="flex items-center justify-center gap-1 mb-0.5">
                    {status === 'On Break' && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping" />}
                    <p className={`text-[10px] font-bold uppercase tracking-wider truncate ${status === 'On Break' ? 'text-amber-800' : 'text-slate-500'}`}>
                      Break Time {status === 'Working' ? '(Frozen)' : ''}
                    </p>
                  </div>
                  <p className={`text-xs sm:text-sm font-bold font-mono ${status === 'On Break' ? 'text-amber-700' : 'text-slate-700'}`}>
                    {formatDigitalDuration(elapsedBreak)}
                  </p>
                  <p className="text-[9px] text-slate-400 font-medium mt-0.5">
                    of 01:00:00 break
                  </p>
                </div>

                <div className="clay-card-flat p-2.5 text-center">
                  <p className="text-[10px] text-slate-500 font-bold uppercase tracking-wider mb-0.5">Clock-Out</p>
                  <p className="text-xs sm:text-sm font-bold font-mono text-slate-800">
                    {formatReadableTime(endTime)}
                  </p>
                </div>
              </div>

              {/* Primary Action Buttons (Tactile Clay) */}
              <div className="pt-3 border-t border-slate-200/60">
                {status === 'Not Started' && (
                  <button
                    onClick={handleStartWorkdayClick}
                    disabled={loadingAction}
                    className="clay-btn clay-btn-success w-full py-3 text-sm sm:text-base font-bold rounded-xl"
                  >
                    <Play size={18} className="fill-white" />
                    <span>{loadingAction ? 'Starting Workday...' : 'Start Workday'}</span>
                  </button>
                )}

                {status === 'Working' && (
                  <div className="flex items-center justify-between gap-2.5">
                    <button
                      onClick={() => handleAction('START_BREAK')}
                      disabled={loadingAction}
                      className="clay-btn clay-btn-warning flex-1 py-2.5 px-4 font-bold text-xs sm:text-sm rounded-xl min-h-[40px]"
                    >
                      <Coffee size={16} />
                      <span>{loadingAction ? 'Updating...' : 'Start Break'}</span>
                    </button>
                    <button
                      onClick={() => setShowEndModal(true)}
                      disabled={loadingAction}
                      className="px-3.5 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 rounded-xl border border-rose-200 transition min-h-[40px] shrink-0"
                      title="End Workday (Requires Confirmation)"
                    >
                      End Workday
                    </button>
                  </div>
                )}

                {status === 'On Break' && (
                  <div className="flex items-center justify-between gap-2.5">
                    <button
                      onClick={() => handleAction('RESUME_WORK')}
                      disabled={loadingAction}
                      className="clay-btn clay-btn-primary flex-1 py-2.5 px-4 font-bold text-xs sm:text-sm rounded-xl min-h-[40px]"
                    >
                      <Play size={16} className="fill-white" />
                      <span>{loadingAction ? 'Updating...' : 'Resume Work (End Break)'}</span>
                    </button>
                    <button
                      onClick={() => setShowEndModal(true)}
                      disabled={loadingAction}
                      className="px-3.5 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 rounded-xl border border-rose-200 transition min-h-[40px] shrink-0"
                      title="End Workday (Requires Confirmation)"
                    >
                      End Workday
                    </button>
                  </div>
                )}

                {status === 'Ended' && (
                  <div className="p-3 clay-card-flat text-center">
                    <p className="text-slate-900 font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5">
                      <CheckCircle2 size={15} className="text-emerald-600" />
                      Workday Completed
                    </p>
                    <p className="text-slate-500 text-[11px] mt-0.5">
                      Your work and break records have been securely saved. Reach out to your admin if any corrections are needed.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* CURRENT TASK CARD / NO TASK IN PROGRESS */}
            {activeTask ? (
              <div className={`clay-card p-4 sm:p-5 relative space-y-3 border transition-all ${
                status === 'On Break'
                  ? '!border-amber-300/80 !bg-amber-50/40 ring-2 ring-amber-200/50'
                  : '!border-indigo-300/80 !bg-indigo-50/30 ring-2 ring-indigo-200/40'
              }`}>
                <div className="flex items-start justify-between gap-3 pb-2.5 border-b border-slate-200/60">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 mb-1 flex-wrap">
                      {status === 'On Break' ? (
                        <span className="clay-pill clay-pill-warning text-[10px] py-0 px-2">
                          <Pause size={10} className="text-amber-700" />
                          Paused during Break
                        </span>
                      ) : (
                        <span className="clay-pill clay-pill-success text-[10px] py-0 px-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
                          Working on Task
                        </span>
                      )}
                      <span className="clay-pill clay-pill-indigo text-[10px] py-0 px-2 truncate max-w-[200px]">
                        {activeTask.project_name}
                      </span>
                      {activeTask.module_name && activeTask.module_name !== 'Unassigned' && (
                        <span className="clay-pill text-[10px] py-0 px-2 bg-teal-50 text-teal-700 border border-teal-200/80 truncate max-w-[160px]">
                          {activeTask.module_name}
                        </span>
                      )}
                    </div>
                    <h3 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight truncate">
                      {activeTask.task_name}
                    </h3>
                  </div>

                  {/* Task Running Timer (FROZEN if on break) */}
                  <div className={`clay-card-flat px-3 py-1.5 text-right shrink-0 ${
                    status === 'On Break' ? '!bg-amber-50/90 !border-amber-300/80' : '!bg-white/95 !border-indigo-200/80'
                  }`}>
                    <p className={`text-[9px] font-bold uppercase tracking-wider ${status === 'On Break' ? 'text-amber-700' : 'text-slate-500'}`}>
                      {status === 'On Break' ? 'Timer (FROZEN)' : 'Task Time Today'}
                    </p>
                    <p className={`font-mono text-base sm:text-lg font-black tracking-tight ${status === 'On Break' ? 'text-amber-700' : 'text-indigo-600'}`}>
                      {formatDigitalDuration(activeTaskElapsed)}
                    </p>
                  </div>
                </div>

                {/* Description & Start Timestamp */}
                <div className="text-xs text-slate-700 space-y-1">
                  <p className="text-slate-600 leading-relaxed font-medium line-clamp-2">
                    {activeTask.description || <span className="italic text-slate-400">No task description entered</span>}
                  </p>
                  <div className="text-[11px] text-slate-500 font-medium flex items-center gap-1.5">
                    <Clock size={12} className="text-indigo-600" />
                    <span>Started at <strong className="text-slate-800">{activeTask.start_time_formatted || '-'}</strong></span>
                  </div>
                </div>

                {/* Action Buttons: Only Switch Task and End Task */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60">
                  <button
                    type="button"
                    onClick={() => {
                      setTaskForm({
                        project_name: '',
                        module_name: '',
                        task_name: '',
                        description: '',
                        project_status: activeTask.my_project_status || 'JUST_STARTED',
                        project_task_id: ''
                      });
                      setProjectModules([]);
                      fetchProjectSuggestions();
                      setShowNewTaskModal(true);
                    }}
                    disabled={loadingAction}
                    className="clay-btn clay-btn-primary py-2 px-3.5 text-xs rounded-xl font-semibold min-h-[38px] flex items-center gap-1.5"
                    title="Switch to a new task (ends current task upon successful submission)"
                  >
                    <span>Switch Task</span>
                    <ArrowRight size={13} />
                  </button>

                  <button
                    type="button"
                    onClick={handleEndActiveTask}
                    disabled={loadingAction}
                    className="clay-btn clay-btn-secondary py-2 px-3.5 text-xs rounded-xl font-bold min-h-[38px] text-rose-600 hover:text-rose-700 hover:bg-rose-50 border border-rose-200/80 flex items-center gap-1.5 transition"
                    title="End current task session (attendance continues)"
                  >
                    <CheckCircle2 size={13} className="text-rose-500" />
                    <span>End Task</span>
                  </button>
                </div>
              </div>
            ) : (
              /* When NO task is active */
              <div className="clay-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center shrink-0 shadow-inner">
                    <Briefcase size={18} />
                  </div>
                  <div>
                    <h4 className="font-bold text-slate-900 text-xs sm:text-sm">
                      {status === 'On Break' ? 'On Break (No Active Task)' : 'No Task in Progress'}
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5 font-medium leading-normal">
                      {status === 'Working' 
                        ? 'Start tracking a specific task or project to log your hours accurately.' 
                        : status === 'On Break'
                        ? 'You are on break. Starting a new task will automatically end your break and start work.'
                        : 'Clock in to begin logging tasks and project durations.'}
                    </p>
                  </div>
                </div>

                {(status === 'Working' || status === 'On Break') && (
                  <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                    {status === 'On Break' && (
                      <button
                        onClick={() => handleAction('RESUME_WORK')}
                        disabled={loadingAction}
                        className="clay-btn clay-btn-secondary py-2 px-3 text-xs rounded-xl font-medium"
                      >
                        <Play size={13} className="fill-indigo-700 text-indigo-700" />
                        <span>Resume Work</span>
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setTaskForm({ project_name: '', module_name: '', task_name: '', description: '', project_status: 'JUST_STARTED' });
                        setProjectModules([]);
                        setShowNewTaskModal(true);
                      }}
                      disabled={loadingAction}
                      className="clay-btn clay-btn-primary py-2 px-3.5 text-xs font-bold rounded-xl shadow-xs"
                    >
                      <Plus size={15} />
                      <span>Start New Task</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ============================================================== */}
          {/* RIGHT COLUMN: My Monthly Attendance & Today's Tasks (~60%)     */}
          {/* ============================================================== */}
          <div className="flex flex-col gap-3 min-h-0 lg:overflow-hidden flex-1">
            
            {/* MY MONTHLY ATTENDANCE SUMMARY CARD */}
            <div className="clay-card p-3.5 sm:p-4 shrink-0">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-200/60">
                <div className="flex items-center gap-2">
                  <Calendar size={17} className="text-indigo-600 shrink-0" />
                  <h3 className="font-bold text-sm sm:text-base text-slate-900">My Monthly Attendance</h3>
                </div>

                {/* Month/Year Selector */}
                <div className="flex items-center gap-1.5 self-start sm:self-auto">
                  <button
                    type="button"
                    onClick={handlePrevAttendanceMonth}
                    disabled={loadingMonthlyAttendance}
                    className="p-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 transition"
                    title="Previous Month"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span className="font-bold text-xs sm:text-sm text-slate-800 px-2 min-w-[125px] text-center">
                    {monthlyAttendance?.month_name || format(new Date(), 'MMMM yyyy')}
                  </span>
                  <button
                    type="button"
                    onClick={handleNextAttendanceMonth}
                    disabled={loadingMonthlyAttendance}
                    className="p-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 transition"
                    title="Next Month"
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              </div>

              {/* 2 Interactive Metric Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-2.5">
                {/* 1. Late Arrivals Card */}
                <button
                  type="button"
                  onClick={() => handleOpenAttendanceModal('late')}
                  className="clay-card-flat p-2.5 sm:p-3 text-left hover:border-amber-300 hover:bg-amber-50/20 hover:shadow-xs transition flex items-center justify-between group cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700 flex items-center gap-1.5">
                      <AlertCircle size={13} className="text-amber-500 shrink-0" />
                      <span>Late Arrivals</span>
                    </p>
                    <p className="text-lg sm:text-xl font-black text-slate-900 mt-0.5">
                      {monthlyAttendance ? `${monthlyAttendance.late_arrivals_count} days` : '...'}
                    </p>
                  </div>
                  <span className="text-[10px] sm:text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-lg group-hover:bg-amber-100 transition shrink-0">
                    View Details →
                  </span>
                </button>

                {/* 2. Completed 9 Hours Card */}
                <button
                  type="button"
                  onClick={() => handleOpenAttendanceModal('nine_hours')}
                  className="clay-card-flat p-2.5 sm:p-3 text-left hover:border-emerald-300 hover:bg-emerald-50/20 hover:shadow-xs transition flex items-center justify-between group cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1.5">
                      <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
                      <span>Completed 8 Hours</span>
                    </p>
                    <p className="text-lg sm:text-xl font-black text-slate-900 mt-0.5">
                      {monthlyAttendance ? `${monthlyAttendance.completed_8_hours_count ?? monthlyAttendance.completed_9_hours_count} days` : '...'}
                    </p>
                  </div>
                  <span className="text-[10px] sm:text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg group-hover:bg-emerald-100 transition shrink-0">
                    View Details →
                  </span>
                </button>
              </div>

              {/* Helper text explaining cutoff & break exclusion */}
              <p className="text-[11px] text-slate-500 mt-2 font-medium flex items-start gap-1.5">
                <Info size={13} className="text-indigo-500 shrink-0 mt-0.5" />
                <span>
                  Assigned shift: {shiftDisplay} IST ({graceMinutes}m grace through {graceCutoffDisplay} IST). Breaks and non-working periods are strictly excluded from the 8-hour dedicated work total.
                </span>
              </p>
            </div>

            <div className="clay-card p-4 sm:p-5 flex-1 min-h-0 flex flex-col">
              {/* Header & Filter (Pinned) */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200/60 shrink-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <ListTodo size={18} className="text-indigo-600 shrink-0" />
                    <h3 className="font-bold text-sm sm:text-base text-slate-900">Today's Tasks</h3>
                    <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                      {dailyTasks.length}
                    </span>
                  </div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700">
                    <Calendar size={13} className="text-indigo-600 shrink-0" />
                    <span>Today • {format(new Date(), 'dd MMM yyyy')}</span>
                  </div>
                </div>

                {projectBreakdown.length > 0 && (
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-bold text-slate-600">Filter Project:</label>
                    <select
                      value={taskFilterProject}
                      onChange={(e) => setTaskFilterProject(e.target.value)}
                      className="clay-input text-xs font-medium py-1.5 px-2.5 min-w-[150px]"
                    >
                      <option value="">All Projects</option>
                      {projectBreakdown.map((p) => (
                        <option key={p.project_name} value={p.project_name}>
                          {p.project_name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

                {/* Project Summary Strip (Pinned) */}
                <div className="clay-inset-well p-3 flex items-center justify-between gap-2.5 my-3 shrink-0">
                  <div className="flex items-center">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Total Tracked Time:</span>
                    <span className="ml-2 font-mono text-sm sm:text-base font-bold text-slate-900">{formatHumanReadableDuration(liveTotalTaskSeconds)}</span>
                  </div>
                </div>

                {/* Tasks List (Scrollable independently) */}
                {loadingTasks ? (
                  <div className="text-center py-8 text-slate-500 text-xs sm:text-sm font-medium">Loading task entries...</div>
                ) : dailyTasks.length === 0 ? (
                  <div className="text-center py-10 clay-inset-well rounded-2xl border-dashed text-slate-500 text-xs sm:text-sm font-medium">
                    No tasks recorded for {formatDisplayDate(selectedTaskDate)}.
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1 divide-y divide-slate-100">
                    {dailyTasks.map((t) => (
                      <div key={t.task_log_id} className="py-2.5 sm:py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 transition px-2 rounded-xl">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-[10px] font-bold text-slate-600 shrink-0 mt-0.5">
                            {t.sr_no}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="clay-pill clay-pill-indigo text-[10px] py-0 px-1.5 truncate max-w-[140px]">
                                {t.project_name}
                              </span>
                              {t.module_name && t.module_name !== 'Unassigned' && (
                                <span className="clay-pill text-[10px] py-0 px-1.5 bg-teal-50 text-teal-700 border border-teal-200/80 truncate max-w-[130px]">
                                  {t.module_name}
                                </span>
                              )}
                              <h4 className="text-xs sm:text-sm font-bold text-slate-900 truncate">{t.task_name}</h4>
                              <span className={`clay-pill text-[9px] py-0 px-1.5 ${
                                t.status === 'COMPLETED'
                                  ? 'clay-pill-success'
                                  : t.status === 'IN_PROGRESS'
                                  ? 'clay-pill-warning'
                                  : 'clay-pill-secondary'
                              }`}>
                                {t.status === 'COMPLETED' ? 'Completed' : t.status === 'IN_PROGRESS' ? 'In Progress' : 'Ended'}
                              </span>
                            </div>
                            {t.description && (
                              <p className="text-[11px] text-slate-500 mt-0.5 font-medium line-clamp-1">{t.description}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-2 pl-7 sm:pl-0 shrink-0 flex-wrap">
                          <div className="text-right mr-1 sm:mr-2">
                            <p className="font-mono text-xs font-bold text-slate-900">
                              {((t.task_log_id && t.task_log_id === (activeTask?.task_log_id || activeTask?.task_id)) || (t.is_running && activeTask))
                                ? formatHumanReadableDuration(activeTaskElapsed)
                                : t.duration_formatted}
                            </p>
                            <p className="text-[10px] text-slate-400 font-medium font-mono">
                              {t.start_time_formatted} — {t.end_time_formatted}
                            </p>
                          </div>

                          {/* Mark completed if unfinished */}
                          {t.status !== 'COMPLETED' && (
                            <button
                              onClick={() => handleCompleteTaskFromList(t)}
                              disabled={loadingAction}
                              className="px-2 py-1 text-[11px] font-bold rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 flex items-center gap-1 transition"
                              title="Mark as Completed"
                            >
                              <Check size={11} />
                              <span>Complete</span>
                            </button>
                          )}

                          {/* Add Progress Note */}
                          <button
                            onClick={() => {
                              setNoteTargetTaskId(t.project_task_id || t.task_id);
                              setNoteContent('');
                              setShowNoteModal(true);
                            }}
                            className="px-2 py-1 text-[11px] font-medium rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 flex items-center gap-1 transition"
                            title="Add Progress Note"
                          >
                            <MessageSquare size={11} />
                            <span>Note</span>
                          </button>

                          <button
                            onClick={() => openEditModal(t)}
                            className="clay-btn clay-btn-secondary px-2 py-1 text-[11px] font-semibold rounded-lg"
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
          </div>
        </div>
      </main>

      {/* ======================================================== */}
      {/* MODAL: MONTHLY ATTENDANCE DETAILS                        */}
      {/* ======================================================== */}
      {showAttendanceModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-5 sm:p-6 max-w-2xl w-full max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 shrink-0">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  Monthly Attendance Details
                </h3>
                <p className="text-xs text-slate-500 font-medium">
                  {monthlyAttendance?.month_name} • Server-Verified Attendance Records
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAttendanceModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition"
              >
                <X size={16} />
              </button>
            </div>

            {/* Filter Tabs */}
            <div className="flex items-center gap-2 my-3 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={() => setAttendanceModalTab('late')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl transition ${
                  attendanceModalTab === 'late'
                    ? 'bg-amber-100 text-amber-900 border border-amber-300 shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Late Arrivals ({monthlyAttendance?.late_arrivals_count || 0})
              </button>
              <button
                type="button"
                onClick={() => setAttendanceModalTab('nine_hours')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl transition ${
                  attendanceModalTab === 'nine_hours'
                    ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Completed 8 Hours ({monthlyAttendance ? (monthlyAttendance.completed_8_hours_count ?? monthlyAttendance.completed_9_hours_count) : 0})
              </button>
              <button
                type="button"
                onClick={() => setAttendanceModalTab('all')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl transition ${
                  attendanceModalTab === 'all'
                    ? 'bg-indigo-100 text-indigo-900 border border-indigo-300 shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                All Days ({monthlyAttendance?.days.length || 0})
              </button>
            </div>

            {/* Attendance Table / List (Scrollable) */}
            <div className="flex-1 min-h-0 overflow-y-auto pr-1">
              {filteredAttendanceDays.length === 0 ? (
                <div className="text-center py-10 clay-inset-well rounded-2xl border-dashed text-slate-500 text-xs sm:text-sm font-medium">
                  No attendance records matching this view.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  <div className="grid grid-cols-4 py-2 px-2 text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0 bg-slate-50 rounded-lg">
                    <span>Date</span>
                    <span>First Clock-In</span>
                    <span>Counted Work</span>
                    <span className="text-right">Attendance Result</span>
                  </div>
                  {filteredAttendanceDays.map((d) => (
                    <div
                      key={d.date}
                      className="grid grid-cols-4 items-center py-2.5 px-2 hover:bg-slate-50 transition rounded-lg"
                    >
                      <div>
                        <p className="font-bold text-slate-900">{d.date_formatted}</p>
                        <p className="text-[10px] text-slate-400 font-medium">{d.day_of_week}</p>
                      </div>

                      <div>
                        <p className="font-mono font-bold text-slate-800">{d.first_clock_in_short}</p>
                        {d.first_clock_in !== '-' && (
                          <span
                            className={`inline-block text-[9px] font-bold px-1.5 py-0.2 rounded ${
                              d.is_late
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {d.is_late ? `Late (>${d.grace_cutoff_display || graceCutoffDisplay})` : 'On Time'}
                          </span>
                        )}
                      </div>

                      <div>
                        <p className="font-mono font-bold text-slate-800">{d.counted_work_formatted}</p>
                        {d.has_record && (
                          <span
                            className={`inline-block text-[9px] font-bold px-1.5 py-0.2 rounded ${
                              (d.completed_8_hours ?? d.completed_9_hours)
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {(d.completed_8_hours ?? d.completed_9_hours) ? '≥ 8 Hours' : '< 8 Hours'}
                          </span>
                        )}
                      </div>

                      <div className="text-right">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            d.attendance_result.includes('Completed 8h') || d.attendance_result.includes('Completed 9h')
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : d.is_late
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : d.has_record
                              ? 'bg-blue-50 text-blue-700 border border-blue-200'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {d.attendance_result}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 flex justify-end shrink-0 mt-2">
              <button
                type="button"
                onClick={() => setShowAttendanceModal(false)}
                className="clay-btn clay-btn-secondary px-4 py-1.5 text-xs font-semibold rounded-xl"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL 1: START WORKDAY WITH INITIAL TASK */}
      {/* ======================================================== */}
      {showStartWorkdayPrompt && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-6 sm:p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold text-slate-900 tracking-tight">Start Workday</h3>
            <p className="text-xs text-slate-500 mt-1 mb-5 font-medium">
              Enter your initial project and task details to clock in.
            </p>

            <form onSubmit={submitStartWorkdayWithTask} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Project Name <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <input
                  type="text"
                  required
                  list="start-project-suggestions"
                  placeholder="Select existing project or enter new name..."
                  value={taskForm.project_name}
                  onChange={(e) => handleProjectNameChange(e.target.value)}
                  className="clay-input w-full px-3.5 py-2.5 text-sm placeholder-slate-400 font-medium"
                />
                <datalist id="start-project-suggestions">
                  {existingProjects.map((p) => (
                    <option key={p.project_id} value={p.name} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Module Name <span className="text-slate-400 font-normal lowercase">(Optional)</span>
                </label>
                <input
                  type="text"
                  list="start-module-suggestions"
                  placeholder="Select existing module or enter module name (e.g. Auth, Billing)..."
                  value={taskForm.module_name}
                  onChange={(e) => setTaskForm({ ...taskForm, module_name: e.target.value })}
                  className="clay-input w-full px-3.5 py-2.5 text-sm placeholder-slate-400 font-medium"
                />
                <datalist id="start-module-suggestions">
                  {projectModules.map((m) => (
                    <option key={m.module_id} value={m.name} />
                  ))}
                </datalist>
              </div>

              <TaskNameSelector
                value={taskForm.task_name}
                onChange={(val) => setTaskForm({ ...taskForm, task_name: val })}
                jobFunction={currentJobFunction}
                disabled={loadingAction}
              />

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  My Project Status <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <select
                  required
                  value={taskForm.project_status}
                  onChange={(e) => setTaskForm({ ...taskForm, project_status: e.target.value })}
                  className="clay-input w-full px-3.5 py-2.5 text-sm font-medium cursor-pointer"
                >
                  <option value="JUST_STARTED">Just Started</option>
                  <option value="IN_PROGRESS">In Progress</option>
                  <option value="COMPLETED">Completed</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Description <span className="text-slate-400 font-normal lowercase">(Optional)</span>
                </label>
                <textarea
                  rows={2}
                  placeholder="Brief details about the task..."
                  value={taskForm.description}
                  onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
                  className="clay-input w-full p-3 text-sm placeholder-slate-400 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setShowStartWorkdayPrompt(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loadingAction}
                  className="clay-btn clay-btn-success px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  {loadingAction ? 'Starting...' : 'Start Work & Task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL 2: START NEW TASK / SWITCH TASK                     */}
      {/* ======================================================== */}
      {showNewTaskModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-6 sm:p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold text-slate-900 tracking-tight">
              {activeTask ? 'Switch Task' : 'Start New Task'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 mb-4 font-medium">
              {activeTask 
                ? 'Enter details for your new task. Your active task will be ended and saved.' 
                : 'Enter your project and task details to start tracking time.'}
            </p>

            {activeTask && (
              <div className="clay-card-flat p-3 mb-4 text-xs font-medium border border-indigo-100 bg-indigo-50/60 rounded-xl">
                <span className="text-slate-500">Currently Active: </span>
                <span className="font-bold text-slate-900">{activeTask.task_name}</span>{' '}
                <span className="text-slate-500">({activeTask.project_name})</span>
              </div>
            )}

            <form onSubmit={handleStartNewTask} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Project Name <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <input
                  type="text"
                  required
                  list="new-project-suggestions"
                  placeholder="Select existing project or enter new name..."
                  value={taskForm.project_name}
                  onChange={(e) => handleProjectNameChange(e.target.value)}
                  className="clay-input w-full px-3.5 py-2.5 text-sm placeholder-slate-400 font-medium"
                />
                <datalist id="new-project-suggestions">
                  {existingProjects.map((p) => (
                    <option key={p.project_id} value={p.name} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Module Name <span className="text-slate-400 font-normal lowercase">(Optional)</span>
                </label>
                <input
                  type="text"
                  list="new-module-suggestions"
                  placeholder="Select existing module or enter module name (e.g. Auth, Analytics)..."
                  value={taskForm.module_name}
                  onChange={(e) => setTaskForm({ ...taskForm, module_name: e.target.value })}
                  className="clay-input w-full px-3.5 py-2.5 text-sm placeholder-slate-400 font-medium"
                />
                <datalist id="new-module-suggestions">
                  {projectModules.map((m) => (
                    <option key={m.module_id} value={m.name} />
                  ))}
                </datalist>
              </div>

              <TaskNameSelector
                value={taskForm.task_name}
                onChange={(val) => setTaskForm({ ...taskForm, task_name: val })}
                jobFunction={currentJobFunction}
                disabled={loadingAction}
              />

              {/* My Project Status - required dropdown */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  My Project Status <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <select
                  required
                  value={taskForm.project_status}
                  onChange={(e) => setTaskForm({ ...taskForm, project_status: e.target.value })}
                  className="clay-input w-full px-3.5 py-2.5 text-sm font-medium cursor-pointer"
                >
                  <option value="JUST_STARTED">Just Started</option>
                  <option value="IN_PROGRESS">In Progress</option>
                  <option value="COMPLETED">Completed</option>
                </select>
              </div>

              {/* Description - optional */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Description <span className="text-slate-400 font-normal lowercase">(Optional)</span>
                </label>
                <textarea
                  rows={2}
                  placeholder="Brief details about what you are working on..."
                  value={taskForm.description}
                  onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
                  className="clay-input w-full p-3 text-sm placeholder-slate-400 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setShowNewTaskModal(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loadingAction}
                  className="clay-btn clay-btn-primary px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  {loadingAction 
                    ? (activeTask ? 'Switching...' : 'Starting...') 
                    : (activeTask ? 'Switch Task' : 'Start Task')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL 4: EDIT TASK DETAILS */}
      {/* ======================================================== */}
      {showEditTaskModal && editingTask && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-6 sm:p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold text-slate-900 tracking-tight">Edit Task Details</h3>
            <p className="text-xs text-slate-500 mt-1 mb-4 font-medium">
              Update project name, task title, or notes.
            </p>

            <div className="clay-card-flat p-4 mb-4 text-xs space-y-1.5 font-medium">
              <div className="flex justify-between text-slate-600">
                <span>Start Time:</span>
                <span className="font-semibold text-slate-800">{editingTask.start_time_formatted}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>End Time:</span>
                <span className="font-semibold text-slate-800">{editingTask.end_time_formatted}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Duration:</span>
                <span className="font-bold text-indigo-700 font-mono">{editingTask.duration_formatted}</span>
              </div>
              <p className="text-[11px] text-slate-400 pt-1">
                Note: Server-recorded timestamps cannot be manually altered.
              </p>
            </div>

            <form onSubmit={submitEditTask} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Project Name <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <input
                  type="text"
                  required
                  value={editTaskForm.project_name}
                  onChange={(e) => {
                    setEditTaskForm({ ...editTaskForm, project_name: e.target.value });
                    fetchModulesForProject(e.target.value);
                  }}
                  className="clay-input w-full px-3.5 py-2.5 text-sm font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Module Name <span className="text-slate-400 font-normal lowercase">(Optional)</span>
                </label>
                <input
                  type="text"
                  list="edit-module-suggestions"
                  placeholder="Module name (leave blank if Unassigned)..."
                  value={editTaskForm.module_name}
                  onChange={(e) => setEditTaskForm({ ...editTaskForm, module_name: e.target.value })}
                  className="clay-input w-full px-3.5 py-2.5 text-sm font-medium"
                />
                <datalist id="edit-module-suggestions">
                  {projectModules.map((m) => (
                    <option key={m.module_id} value={m.name} />
                  ))}
                </datalist>
              </div>

              <TaskNameSelector
                value={editTaskForm.task_name}
                onChange={(val) => setEditTaskForm({ ...editTaskForm, task_name: val })}
                jobFunction={currentJobFunction}
                disabled={loadingAction}
              />

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  My Project Status <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <select
                  required
                  value={editTaskForm.project_status || 'JUST_STARTED'}
                  onChange={(e) => setEditTaskForm({ ...editTaskForm, project_status: e.target.value })}
                  className="clay-input w-full px-3.5 py-2.5 text-sm font-medium cursor-pointer"
                >
                  <option value="JUST_STARTED">Just Started</option>
                  <option value="IN_PROGRESS">In Progress</option>
                  <option value="COMPLETED">Completed</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editTaskForm.description}
                  onChange={(e) => setEditTaskForm({ ...editTaskForm, description: e.target.value })}
                  className="clay-input w-full p-3 text-sm font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setShowEditTaskModal(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loadingAction}
                  className="clay-btn clay-btn-primary px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  {loadingAction ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL 5: CONFIRM END WORKDAY */}
      {/* ======================================================== */}
      {showEndModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-6 sm:p-7 max-w-sm w-full">
            <h3 className="text-xl font-bold text-slate-900 tracking-tight">End Workday?</h3>
            <p className="text-xs text-slate-600 mt-2 mb-6 leading-relaxed font-medium">
              Are you sure you want to clock out? Once ended, your workday is recorded and locked for the day.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                onClick={() => setShowEndModal(false)}
                className="clay-btn clay-btn-secondary px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
              >
                Cancel
              </button>
              <button
                onClick={() => handleAction('END_WORK')}
                disabled={loadingAction}
                className="clay-btn clay-btn-danger px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-xl"
              >
                {loadingAction ? 'Ending...' : 'Yes, End Workday'}
              </button>
            </div>
          </div>
        </div>
      )}


      {/* ======================================================== */}
      {/* MODAL 7: ADD PROGRESS NOTE */}
      {/* ======================================================== */}
      {/* ======================================================== */}
      {/* MODAL: CHROME EXTENSION DOWNLOAD & INSTRUCTIONS */}
      {/* ======================================================== */}
      {showExtensionModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-6 sm:p-7 max-w-lg w-full">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                  <Puzzle size={18} />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">Knowletive Chrome Extension</h3>
                  <p className="text-[11px] text-slate-500 font-medium">Centralized Time Tracking for Google Chrome & Brave</p>
                </div>
              </div>
              <button
                onClick={() => setShowExtensionModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition"
              >
                <X size={16} />
              </button>
            </div>

            <div className="my-5 space-y-4">
              <div className="p-3.5 bg-indigo-50/80 border border-indigo-100 rounded-xl space-y-1 text-xs">
                <div className="flex items-center justify-between font-bold text-indigo-950">
                  <span>Backend Connection</span>
                  <span className="clay-pill clay-pill-emerald text-[10px] py-0 px-1.5">Production Centralized</span>
                </div>
                <p className="text-[11px] text-indigo-700 font-mono break-all">
                  https://timetracker-api.knowletive.in
                </p>
                <p className="text-[11px] text-slate-600 pt-1">
                  Pre-configured to sync all work sessions, breaks, and daily progress to the central database.
                </p>
              </div>

              <div>
                <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">Step-by-Step Installation</h4>
                <ol className="text-xs text-slate-600 space-y-2 list-decimal list-inside font-medium leading-relaxed">
                  <li>
                    <strong>Download</strong> the extension package using the button below and extract the ZIP file on your computer.
                  </li>
                  <li>
                    Open Google Chrome and navigate to <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-indigo-600 text-[11px]">chrome://extensions</span> in your address bar.
                  </li>
                  <li>
                    Toggle <strong>Developer mode</strong> ON in the top right corner.
                  </li>
                  <li>
                    Click the <strong>Load unpacked</strong> button in the top left and select the extracted folder.
                  </li>
                  <li>
                    Click the Knowletive puzzle icon on your Chrome toolbar, sign in with your employee email/username, and begin tracking!
                  </li>
                </ol>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100">
              <span className="text-[11px] text-slate-400 font-medium">Package: knowletive-extension.zip (v1.0.0)</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowExtensionModal(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2 text-xs font-semibold rounded-xl"
                >
                  Close
                </button>
                <a
                  href="/knowletive-extension.zip"
                  download="knowletive-extension.zip"
                  className="clay-btn clay-btn-primary px-4 py-2 text-xs font-semibold rounded-xl flex items-center gap-1.5"
                >
                  <Download size={14} />
                  <span>Download Extension (.zip)</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {showNoteModal && (
        <div className="clay-modal-overlay">
          <div className="clay-modal-dialog p-6 sm:p-7 max-w-md w-full">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <MessageSquare size={16} className="text-indigo-600" />
                <span>Add Task Progress Note</span>
              </h3>
              <button onClick={() => setShowNoteModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleAddNoteSubmit} className="space-y-4 pt-3">
              <p className="text-xs text-slate-600 leading-relaxed font-medium">
                Record a progress note explaining work done, obstacles, or remaining steps on this task.
              </p>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Progress Note <span className="text-rose-500 font-bold">* Required</span>
                </label>
                <textarea
                  required
                  rows={3}
                  placeholder="e.g. Completed unit tests and API integration; pending UI review..."
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  className="clay-input w-full p-3 text-sm font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNoteModal(false)}
                  className="clay-btn clay-btn-secondary px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loadingAction}
                  className="clay-btn clay-btn-primary px-5 py-2 text-xs sm:text-sm font-semibold rounded-xl"
                >
                  {loadingAction ? 'Saving...' : 'Save Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
