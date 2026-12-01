import os
import uuid
import threading
from datetime import datetime, timezone
import zoneinfo
from django.db.models import Q
from .models import User, TimeEvent, TaskLog, TimesheetEntry, AuditLog, SystemSettings

IST_TZ = zoneinfo.ZoneInfo("Asia/Kolkata")

class TimeEventStorage:
    def __init__(self):
        self._lock = threading.RLock()
        self.use_mock = False # Supabase migration complete
        self.local_file = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'local_sheets_mock.json')

    def _ensure_mock_file(self):
        """Backward compatibility for tests and local inspection."""
        pass

    def record_event(self, user_id, event_type, source='web', session_id=None, timestamp=None):
        with self._lock:
            event_id = str(uuid.uuid4())
            if not timestamp:
                now_utc = datetime.now(timezone.utc)
                ts_str = now_utc.isoformat().replace("+00:00", "Z")
            elif isinstance(timestamp, datetime):
                ts_str = timestamp.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
            else:
                ts_str = str(timestamp).replace("+00:00", "Z")
            
            TimeEvent.objects.create(
                event_id=event_id,
                user_id=int(user_id),
                event_type=event_type,
                timestamp=ts_str,
                source=source,
                session_id=session_id or ''
            )

            # Snapshot the user's active shift on START_WORK so historical dates remain immutable
            if event_type == 'START_WORK':
                try:
                    ts_cleaned = ts_str.replace("Z", "+00:00")
                    ev_dt = datetime.fromisoformat(ts_cleaned)
                    if ev_dt.tzinfo is None:
                        ev_dt = ev_dt.replace(tzinfo=timezone.utc)
                    ev_ist_date = ev_dt.astimezone(IST_TZ).date().isoformat()
                    self.ensure_attendance_slot_snapshot(user_id, ev_ist_date)
                except Exception:
                    pass
            
            self.log_audit(
                action=f"TIME_EVENT_{event_type}",
                actor=f"User ID {user_id}",
                details={"event_id": event_id, "source": source, "timestamp": ts_str}
            )
            return {'event_id': event_id, 'timestamp': ts_str}

    def log_audit(self, action, actor, details):
        with self._lock:
            log_id = str(uuid.uuid4())
            timestamp = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            AuditLog.objects.create(
                log_id=log_id,
                action=action,
                actor=actor,
                timestamp=timestamp,
                details=details
            )

    def get_events_for_user(self, user_id):
        with self._lock:
            return list(TimeEvent.objects.filter(user_id=int(user_id)).order_by('timestamp').values())

    def get_all_events(self):
        with self._lock:
            return list(TimeEvent.objects.all().order_by('timestamp').values())

    def correct_event(self, event_id, new_event_type, new_timestamp, admin_email, reason):
        with self._lock:
            if not reason or not reason.strip():
                raise ValueError("Correction reason is strictly mandatory.")
            ev = TimeEvent.objects.filter(event_id=event_id).first()
            if not ev:
                raise ValueError(f"Event with id {event_id} not found.")
            original_event = {'event_type': ev.event_type, 'timestamp': ev.timestamp}
            if new_event_type: ev.event_type = new_event_type
            if new_timestamp: ev.timestamp = new_timestamp
            ev.save()
            
            self.log_audit(
                action="ADMIN_CORRECTION",
                actor=admin_email,
                details={
                    "event_id": event_id,
                    "original_value": original_event,
                    "corrected_value": {"event_type": ev.event_type, "timestamp": ev.timestamp},
                    "reason": reason.strip(),
                    "admin": admin_email,
                    "correction_time": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
                }
            )
            return True

    def get_audit_logs(self):
        with self._lock:
            return list(AuditLog.objects.all().order_by('-timestamp').values())

    def get_settings(self):
        with self._lock:
            from .constants import DEFAULT_SLOT_IN_TIME_STR, DEFAULT_SLOT_OUT_TIME_STR
            settings = SystemSettings.objects.first()
            if not settings:
                settings = SystemSettings.objects.create(
                    work_start_time=DEFAULT_SLOT_IN_TIME_STR,
                    work_end_time=DEFAULT_SLOT_OUT_TIME_STR
                )
            return {
                'company_name': settings.company_name,
                'workspace_name': settings.workspace_name,
                'work_start_time': settings.work_start_time,
                'work_end_time': settings.work_end_time,
                'timezone': settings.timezone
            }

    def update_settings(self, new_settings, admin_email="admin"):
        with self._lock:
            settings = SystemSettings.objects.first()
            if not settings:
                settings = SystemSettings.objects.create()
            if 'company_name' in new_settings: settings.company_name = new_settings['company_name']
            if 'workspace_name' in new_settings: settings.workspace_name = new_settings['workspace_name']
            if 'work_start_time' in new_settings: settings.work_start_time = new_settings['work_start_time']
            if 'work_end_time' in new_settings: settings.work_end_time = new_settings['work_end_time']
            if 'timezone' in new_settings: settings.timezone = new_settings['timezone']
            settings.save()
            self.log_audit(action="UPDATE_SETTINGS", actor=admin_email, details=new_settings)
            return True

    def save_timesheet_entry(self, user_id, work_date, project_name, task_name, work_description, updated_by):
        with self._lock:
            from .shift_utils import get_employee_shift_for_date
            user_id = int(user_id)
            entry_id = str(uuid.uuid4())
            now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            
            u = User.objects.filter(id=user_id).first()
            resolved_shift = get_employee_shift_for_date(u, work_date)
            in_slot = resolved_shift.slot_in_str
            out_slot = resolved_shift.slot_out_str
            grace = resolved_shift.grace_minutes

            entry = TimesheetEntry.objects.filter(user_id=user_id, date=work_date).first()
            if entry:
                entry.project_name = project_name
                entry.task_name = task_name
                entry.work_description = work_description
                if not entry.slot_in_time and not entry.slot_out_time:
                    entry.slot_in_time = in_slot
                    entry.slot_out_time = out_slot
                    entry.grace_minutes = grace
                entry.save()
                entry_id = entry.entry_id
            else:
                entry = TimesheetEntry.objects.create(
                    entry_id=entry_id,
                    user_id=user_id,
                    date=work_date,
                    project_name=project_name,
                    task_name=task_name,
                    work_description=work_description,
                    slot_in_time=in_slot,
                    slot_out_time=out_slot,
                    grace_minutes=grace
                )
            self.log_audit(
                action="TIMESHEET_ENTRY_SAVED", actor=updated_by,
                details={"user_id": user_id, "date": work_date, "project_name": project_name, "task_name": task_name}
            )
            return {
                'entry_id': entry_id, 'user_id': user_id, 'date': work_date,
                'project_name': project_name, 'task_name': task_name,
                'work_description': work_description, 'updated_at': now_iso,
                'slot_in_time': entry.slot_in_time or in_slot,
                'slot_out_time': entry.slot_out_time or out_slot,
                'grace_minutes': entry.grace_minutes if entry.grace_minutes is not None else grace
            }

    def ensure_attendance_slot_snapshot(self, user_id, work_date):
        with self._lock:
            from .shift_utils import get_employee_shift_for_date
            user_id = int(user_id)
            u = User.objects.filter(id=user_id).first()
            if not u:
                return None

            entry = TimesheetEntry.objects.filter(user_id=user_id, date=work_date).first()
            if entry:
                if not entry.slot_in_time and not entry.slot_out_time:
                    resolved_shift = get_employee_shift_for_date(u, work_date, entry_override=entry)
                    entry.slot_in_time = resolved_shift.slot_in_str
                    entry.slot_out_time = resolved_shift.slot_out_str
                    entry.grace_minutes = resolved_shift.grace_minutes
                    entry.save(update_fields=['slot_in_time', 'slot_out_time', 'grace_minutes'])
                return entry
            else:
                resolved_shift = get_employee_shift_for_date(u, work_date)
                entry = TimesheetEntry.objects.create(
                    entry_id=str(uuid.uuid4()),
                    user_id=user_id,
                    date=work_date,
                    slot_in_time=resolved_shift.slot_in_str,
                    slot_out_time=resolved_shift.slot_out_str,
                    grace_minutes=resolved_shift.grace_minutes
                )
                return entry

    def get_timesheet_entries_for_month(self, user_id, year, month):
        with self._lock:
            prefix = f"{year:04d}-{month:02d}-"
            return list(TimesheetEntry.objects.filter(user_id=int(user_id), date__startswith=prefix).values())

    def calculate_task_duration(self, task, now_utc=None, user=None):
        if not task: return 0
        if now_utc is None: now_utc = datetime.now(timezone.utc)
        t_dict = task if isinstance(task, dict) else task.__dict__
        base_sec = int(t_dict.get('duration_seconds') or 0)
        if t_dict.get('status') == 'IN_PROGRESS' and t_dict.get('current_segment_start'):
            try:
                from .shift_utils import get_employee_shift_for_date
                cleaned = str(t_dict['current_segment_start']).replace("Z", "+00:00")
                seg_start = datetime.fromisoformat(cleaned)
                if seg_start.tzinfo is None:
                    seg_start = seg_start.replace(tzinfo=timezone.utc)
                now_ist_date = now_utc.astimezone(IST_TZ).date()
                seg_ist_date = seg_start.astimezone(IST_TZ).date()
                task_user = user
                if task_user is None and t_dict.get('user_id'):
                    task_user = User.objects.filter(id=int(t_dict['user_id'])).first()
                shift = get_employee_shift_for_date(task_user, seg_ist_date)
                cutoff_utc = shift.slot_out_dt.astimezone(timezone.utc)
                # Accumulate if started today in IST, or overnight shift still within shift cutoff
                if seg_ist_date == now_ist_date or (shift.is_overnight and now_utc < cutoff_utc):
                    effective_now = min(now_utc, cutoff_utc)
                    if effective_now > seg_start:
                        base_sec += max(0, int((effective_now - seg_start).total_seconds()))
            except Exception: pass
        elif not t_dict.get('work_segments') and not t_dict.get('duration_seconds') and t_dict.get('start_time') and t_dict.get('end_time'):
            try:
                s_dt = datetime.fromisoformat(str(t_dict['start_time']).replace("Z", "+00:00"))
                e_dt = datetime.fromisoformat(str(t_dict['end_time']).replace("Z", "+00:00"))
                base_sec = max(0, int((e_dt - s_dt).total_seconds()))
            except Exception: base_sec = 0
        return base_sec

    def _get_current_utc(self):
        try:
            from .auto_closure_service import get_current_ist_time
            return get_current_ist_time().astimezone(timezone.utc)
        except Exception:
            return datetime.now(timezone.utc)

    def start_task(self, user_id, project_name, task_name, description, user_email, employee_id='', employee_name='', project_task_id=None, module_name='', module_id=None):
        with self._lock:
            user_id = int(user_id)
            if not project_name or not project_name.strip(): raise ValueError("Project name is required.")
            if not task_name or not task_name.strip(): raise ValueError("Task name is required.")
            now_utc_dt = self._get_current_utc()
            now_utc = now_utc_dt.isoformat().replace("+00:00", "Z")
            today_ist = now_utc_dt.astimezone(IST_TZ).date().isoformat()
            
            active_existing = self.get_active_task_for_user(user_id)
            if active_existing:
                self.end_task(user_id=user_id, task_log_id=active_existing.get('task_log_id') if isinstance(active_existing, dict) else active_existing.task_id, user_email=user_email)
                
            task_log_id = str(uuid.uuid4())

            # Find or create stable Project, ProjectModule & ProjectTask
            project_id_val = None
            task_id_val = project_task_id
            resolved_module_id = None
            clean_mname = (module_name or '').strip()
            if clean_mname.lower() == 'unassigned':
                clean_mname = ''
            resolved_module_name = clean_mname

            try:
                from .models import Project, ProjectModule, ProjectTask, WorkSession
                clean_pname = project_name.strip()
                clean_tname = task_name.strip()
                
                project = Project.objects.filter(name__iexact=clean_pname).first()
                if not project:
                    project = Project.objects.create(
                        name=clean_pname,
                        description=f"Project for {clean_pname}",
                        status='IN_PROGRESS',
                        first_started_at=now_utc_dt
                    )
                elif not project.first_started_at:
                    project.first_started_at = now_utc_dt
                    project.save(update_fields=['first_started_at'])
                project_id_val = project.project_id

                mod_obj = None
                if module_id:
                    mod_obj = ProjectModule.objects.filter(module_id=module_id, project=project).first()
                if not mod_obj and clean_mname:
                    mod_obj = ProjectModule.objects.filter(project=project, name__iexact=clean_mname).first()
                    if not mod_obj:
                        mod_obj = ProjectModule.objects.create(project=project, name=clean_mname)

                if task_id_val:
                    project_task = ProjectTask.objects.filter(task_id=task_id_val, assigned_to_id=user_id).first()
                else:
                    # Every submission creates a distinct new task entry with a unique ID;
                    # never silently resume or merge entries by task name.
                    project_task = None

                if not project_task:
                    if mod_obj:
                        resolved_module_id = mod_obj.module_id
                        resolved_module_name = mod_obj.name
                    project_task = ProjectTask.objects.create(
                        project=project,
                        module=mod_obj,
                        module_name=resolved_module_name,
                        title=clean_tname,
                        description=(description or '').strip(),
                        assigned_to_id=user_id,
                        status='IN_PROGRESS',
                        first_started_at=now_utc_dt
                    )
                else:
                    if mod_obj:
                        project_task.module = mod_obj
                        project_task.module_name = mod_obj.name
                        resolved_module_id = mod_obj.module_id
                        resolved_module_name = mod_obj.name
                    else:
                        if project_task.module:
                            resolved_module_id = project_task.module.module_id
                            resolved_module_name = project_task.module.name
                        elif project_task.module_name:
                            resolved_module_name = project_task.module_name.strip()
                    if project_task.status == 'NOT_STARTED':
                        project_task.status = 'IN_PROGRESS'
                    if not project_task.first_started_at:
                        project_task.first_started_at = now_utc_dt
                    if description and description.strip():
                        project_task.description = description.strip()
                    project_task.save()

                task_id_val = project_task.task_id
                
                # Create WorkSession
                WorkSession.objects.create(
                    task=project_task,
                    user_id=user_id,
                    date=today_ist,
                    start_time=now_utc,
                    current_segment_start=now_utc,
                    status='IN_PROGRESS',
                    task_log_id=task_log_id
                )
            except Exception:
                pass

            TaskLog.objects.create(
                task_id=task_log_id, user_id=user_id, employee_id=employee_id or '', employee_name=employee_name or '',
                date=today_ist, project_name=project_name.strip(), task_name=task_name.strip(),
                description=(description or '').strip(), start_time=now_utc, end_time=None,
                status='IN_PROGRESS', duration_seconds=0, current_segment_start=now_utc,
                work_segments=[], created_at=now_utc, updated_at=now_utc,
                project_id=project_id_val, project_task_id=task_id_val,
                module_id=resolved_module_id, module_name=resolved_module_name or None,
                is_explicit_completed=False, completed_at=None
            )
            new_task_dict = list(TaskLog.objects.filter(task_id=task_log_id).values())[0]
            new_task_dict['task_log_id'] = new_task_dict.pop('task_id')
            self.log_audit(action="TASK_STARTED", actor=user_email, details={"task_log_id": task_log_id, "project_name": project_name.strip(), "module_name": resolved_module_name or 'Unassigned', "task_name": task_name.strip(), "start_time": now_utc})
            return new_task_dict

    def pause_active_task(self, user_id, pause_time_iso=None):
        with self._lock:
            user_id = int(user_id)
            now_utc_dt = datetime.now(timezone.utc)
            if not pause_time_iso: pause_time_iso = now_utc_dt.isoformat().replace("+00:00", "Z")
            else:
                try: now_utc_dt = datetime.fromisoformat(pause_time_iso.replace("Z", "+00:00"))
                except Exception: pass
            
            task = TaskLog.objects.filter(user_id=user_id, status='IN_PROGRESS').first()
            if task:
                seg_start_str = task.current_segment_start or task.start_time
                seg_sec = 0
                if seg_start_str:
                    try:
                        s_dt = datetime.fromisoformat(seg_start_str.replace("Z", "+00:00"))
                        seg_sec = max(0, int((now_utc_dt - s_dt).total_seconds()))
                    except Exception: pass
                task.duration_seconds += seg_sec
                segments = list(task.work_segments) if task.work_segments else []
                segments.append({'start_time': seg_start_str, 'end_time': pause_time_iso, 'duration_seconds': seg_sec})
                task.work_segments = segments
                task.current_segment_start = None
                task.status = 'PAUSED'
                task.updated_at = pause_time_iso
                task.save()

                # Sync WorkSession and ProjectTask atomically
                try:
                    from .models import WorkSession, ProjectTask
                    ws = None
                    if task.project_task_id:
                        ws = WorkSession.objects.filter(task__task_id=task.project_task_id, user_id=user_id, status='IN_PROGRESS').first()
                    if not ws:
                        ws = WorkSession.objects.filter(user_id=user_id, status='IN_PROGRESS').first()
                    if ws:
                        ws.duration_seconds = task.duration_seconds
                        ws.work_segments = task.work_segments
                        ws.current_segment_start = None
                        ws.status = 'PAUSED'
                        ws.updated_at = pause_time_iso
                        ws.save()
                    if task.project_task_id:
                        pt = ProjectTask.objects.filter(task_id=task.project_task_id).first()
                        if pt:
                            pt.total_duration_seconds += seg_sec
                            pt.save()
                except Exception as e:
                    logger.error(f"Error syncing WorkSession on pause: {e}")
                
                t_dict = list(TaskLog.objects.filter(task_id=task.task_id).values())[0]
                t_dict['task_log_id'] = t_dict.pop('task_id')
                return t_dict
            return None

    def resume_active_task(self, user_id, resume_time_iso=None):
        with self._lock:
            user_id = int(user_id)
            if not resume_time_iso: resume_time_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            task = TaskLog.objects.filter(user_id=user_id, status='PAUSED').first()
            if task:
                task.status = 'IN_PROGRESS'
                task.current_segment_start = resume_time_iso
                task.updated_at = resume_time_iso
                task.save()

                # Sync WorkSession atomically
                try:
                    from .models import WorkSession
                    ws = None
                    if task.project_task_id:
                        ws = WorkSession.objects.filter(task__task_id=task.project_task_id, user_id=user_id, status='PAUSED').first()
                    if not ws:
                        ws = WorkSession.objects.filter(user_id=user_id, status='PAUSED').first()
                    if ws:
                        ws.status = 'IN_PROGRESS'
                        ws.current_segment_start = resume_time_iso
                        ws.updated_at = resume_time_iso
                        ws.save()
                except Exception as e:
                    logger.error(f"Error syncing WorkSession on resume: {e}")

                t_dict = list(TaskLog.objects.filter(task_id=task.task_id).values())[0]
                t_dict['task_log_id'] = t_dict.pop('task_id')
                return t_dict
            return None

    def end_task(self, user_id, task_log_id=None, user_email='employee', is_explicit_completed=False):
        with self._lock:
            user_id = int(user_id)
            now_utc_dt = self._get_current_utc()
            now_utc = now_utc_dt.isoformat().replace("+00:00", "Z")
            
            qs = TaskLog.objects.filter(user_id=user_id)
            if task_log_id: qs = qs.filter(task_id=task_log_id, status__in=['IN_PROGRESS', 'PAUSED'])
            else: qs = qs.filter(status__in=['IN_PROGRESS', 'PAUSED'])
            
            task = qs.first()
            if not task: return None
            
            seg_sec = 0
            if task.status == 'IN_PROGRESS':
                seg_start_str = task.current_segment_start or task.start_time
                seg_sec = 0
                if seg_start_str:
                    try:
                        s_dt = datetime.fromisoformat(seg_start_str.replace("Z", "+00:00"))
                        seg_sec = max(0, int((now_utc_dt - s_dt).total_seconds()))
                    except Exception: pass
                task.duration_seconds += seg_sec
                segments = list(task.work_segments) if task.work_segments else []
                segments.append({'start_time': seg_start_str, 'end_time': now_utc, 'duration_seconds': seg_sec})
                task.work_segments = segments
                
            task.current_segment_start = None
            task.end_time = now_utc
            if is_explicit_completed:
                task.status = 'COMPLETED'
                task.is_explicit_completed = True
                task.completed_at = now_utc
            else:
                task.status = 'ENDED'
                task.is_explicit_completed = False
            task.updated_at = now_utc
            task.save()

            try:
                from .models import ProjectTask, WorkSession, User
                if task.project_task_id:
                    p_task = ProjectTask.objects.filter(task_id=task.project_task_id).first()
                    if p_task:
                        p_task.total_duration_seconds += seg_sec
                        if is_explicit_completed:
                            p_task.status = 'COMPLETED'
                            p_task.completed_at = now_utc_dt
                            user_obj = User.objects.filter(id=user_id).first()
                            if user_obj:
                                p_task.completed_by = user_obj
                        p_task.save()

                ws = WorkSession.objects.filter(task_log_id=task.task_id).first()
                if not ws and task.project_task_id:
                    ws = WorkSession.objects.filter(task__task_id=task.project_task_id, user_id=user_id, status__in=['IN_PROGRESS', 'PAUSED']).first()
                if ws:
                    ws.duration_seconds = task.duration_seconds
                    ws.work_segments = task.work_segments
                    ws.current_segment_start = None
                    ws.end_time = now_utc
                    ws.status = 'COMPLETED' if is_explicit_completed else 'ENDED'
                    ws.save()
            except Exception:
                pass
            
            t_dict = list(TaskLog.objects.filter(task_id=task.task_id).values())[0]
            t_dict['task_log_id'] = t_dict.pop('task_id')
            self.log_audit(action="TASK_ENDED", actor=user_email, details={"task_log_id": task.task_id, "project_name": task.project_name, "task_name": task.task_name, "end_time": now_utc, "is_completed": is_explicit_completed})
            return t_dict

    def end_any_active_task_for_user(self, user_id, end_time_iso=None, exclude_task_id=None):
        with self._lock:
            qs = TaskLog.objects.filter(user_id=int(user_id), status__in=['IN_PROGRESS', 'PAUSED'])
            if exclude_task_id:
                qs = qs.exclude(project_task_id=str(exclude_task_id))
            task = qs.first()
            if task:
                return self.end_task(user_id=user_id, task_log_id=task.task_id)
            return None

    def get_active_task_for_user(self, user_id):
        with self._lock:
            task = TaskLog.objects.filter(user_id=int(user_id), status__in=['IN_PROGRESS', 'PAUSED']).first()
            if task:
                t_dict = list(TaskLog.objects.filter(task_id=task.task_id).values())[0]
                t_dict['task_log_id'] = t_dict.pop('task_id')
                return t_dict
            return None

    def get_running_task_for_user(self, user_id):
        with self._lock:
            task = TaskLog.objects.filter(user_id=int(user_id), status='IN_PROGRESS').first()
            if task:
                t_dict = list(TaskLog.objects.filter(task_id=task.task_id).values())[0]
                t_dict['task_log_id'] = t_dict.pop('task_id')
                return t_dict
            return None

    def update_task_details(self, user_id, task_log_id, project_name=None, task_name=None, description=None, user_email='employee', module_name=None, module_id=None):
        with self._lock:
            user_id = int(user_id)
            now_utc = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            task = TaskLog.objects.filter(user_id=user_id, task_id=task_log_id).first()
            if not task: raise ValueError("Task log entry not found or unauthorized.")
            if project_name is not None and project_name.strip(): task.project_name = project_name.strip()
            if task_name is not None and task_name.strip(): task.task_name = task_name.strip()
            if description is not None: task.description = description.strip()

            if module_name is not None or module_id is not None:
                from .models import Project, ProjectModule, ProjectTask
                clean_mod = (module_name or '').strip() if module_name is not None else None
                if clean_mod and clean_mod.lower() == 'unassigned':
                    clean_mod = ''
                mod_obj = None
                proj_obj = None
                if task.project_id:
                    proj_obj = Project.objects.filter(project_id=task.project_id).first()
                if not proj_obj and task.project_name:
                    proj_obj = Project.objects.filter(name__iexact=task.project_name.strip()).first()

                if module_id and proj_obj:
                    mod_obj = ProjectModule.objects.filter(module_id=module_id, project=proj_obj).first()
                elif clean_mod and proj_obj:
                    mod_obj = ProjectModule.objects.filter(project=proj_obj, name__iexact=clean_mod).first()
                    if not mod_obj:
                        mod_obj = ProjectModule.objects.create(project=proj_obj, name=clean_mod)

                if mod_obj:
                    task.module_id = mod_obj.module_id
                    task.module_name = mod_obj.name
                elif clean_mod == '':
                    task.module_id = None
                    task.module_name = None
                elif clean_mod:
                    task.module_id = None
                    task.module_name = clean_mod

                if task.project_task_id:
                    pt = ProjectTask.objects.filter(task_id=task.project_task_id).first()
                    if pt:
                        pt.module = mod_obj
                        pt.module_name = mod_obj.name if mod_obj else (clean_mod or '')
                        pt.save(update_fields=['module', 'module_name', 'updated_at'])

            task.updated_at = now_utc
            task.save()
            t_dict = list(TaskLog.objects.filter(task_id=task.task_id).values())[0]
            t_dict['task_log_id'] = t_dict.pop('task_id')
            self.log_audit(action="TASK_DETAILS_UPDATED", actor=user_email, details={"task_log_id": task_log_id})
            return t_dict

    def get_tasks_for_user_and_date(self, user_id, date_str):
        with self._lock:
            tasks = list(TaskLog.objects.filter(user_id=int(user_id), date=date_str).order_by('start_time').values())
            for t in tasks: t['task_log_id'] = t.pop('task_id')
            return tasks

    def get_all_tasks_for_date(self, date_str, filter_user_id=None, filter_project=None):
        with self._lock:
            qs = TaskLog.objects.filter(date=date_str)
            if filter_user_id: qs = qs.filter(user_id=int(filter_user_id))
            if filter_project: qs = qs.filter(project_name__icontains=filter_project)
            tasks = list(qs.order_by('start_time').values())
            for t in tasks: t['task_log_id'] = t.pop('task_id')
            return tasks

    def get_all_tasks(self, start_date=None, end_date=None, user_id=None, project=None):
        with self._lock:
            qs = TaskLog.objects.all()
            if start_date: qs = qs.filter(date__gte=start_date)
            if end_date: qs = qs.filter(date__lte=end_date)
            if user_id: qs = qs.filter(user_id=int(user_id))
            if project: qs = qs.filter(project_name__icontains=project)
            tasks = list(qs.order_by('start_time').values())
            for t in tasks: t['task_log_id'] = t.pop('task_id')
            return tasks

    def get_events_between_dates(self, start_date, end_date):
        with self._lock:
            return list(TimeEvent.objects.filter(timestamp__gte=start_date, timestamp__lte=end_date).order_by('timestamp').values())

    def delete_task_log(self, user_id, task_log_id, admin_email, reason):
        with self._lock:
            if not reason or not reason.strip(): raise ValueError("Deletion reason is mandatory.")
            task = TaskLog.objects.filter(task_id=task_log_id).first()
            if not task: raise ValueError(f"Task with id {task_log_id} not found.")
            task_dict = {
                "task_log_id": task.task_id, "user_id": task.user_id, "project": task.project_name,
                "task": task.task_name, "duration": task.duration_seconds
            }
            task.delete()
            self.log_audit(action="ADMIN_TASK_DELETION", actor=admin_email, details={"task_log_id": task_log_id, "deleted_task": task_dict, "reason": reason.strip(), "admin": admin_email})
            return True

storage = TimeEventStorage()
