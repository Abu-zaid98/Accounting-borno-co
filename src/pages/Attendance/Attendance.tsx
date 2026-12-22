import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { dbService } from '../../services/db';
import { calculateAttendanceMetrics } from '../../services/attendance';
import { useSettings } from '../../context/SettingsContext';
import type {
  AttendanceAuditLog,
  AttendanceDocument,
  AttendanceStatus,
  EmployeeDocument,
  GeneralSettingsDocument,
  ShiftType,
  TemporaryExitRecord,
} from '../../types';
import { ConfirmModal } from '../../components/ui/ConfirmModal';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../components/ui/Toast';
import { LoadingState } from '../../components/ui/LoadingState';
import { QuickBulkAttendanceModal } from '../../components/attendance/QuickBulkAttendanceModal';
import { MonthlyHoursHub } from '../../components/attendance/MonthlyHoursHub';
import {
  Calendar,
  Edit,
  Trash2,
  UserCheck,
  UserX,
  X,
  Search,
  ArrowRightLeft,
  LogOut,
  CheckCircle2,
  AlertCircle,
  BarChart3,
  Sun,
  Moon,
  Sparkles,
  CheckCheck,
  BookOpen,
  Info,
} from 'lucide-react';

const statusLabel: Record<AttendanceStatus, string> = {
  present: 'حاضر',
  temporary_exit: 'خروج مؤقت',
  checked_out: 'تم الانصراف',
  absent: 'غائب',
  late: 'حاضر',
  outside_shift: 'حاضر',
};

const statusClass: Record<AttendanceStatus, string> = {
  present: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  temporary_exit: 'bg-amber-50 text-amber-700 border-amber-200',
  checked_out: 'bg-gray-100 text-gray-700 border-gray-300',
  absent: 'bg-red-50 text-red-700 border-red-200',
  late: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  outside_shift: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

const toDateTimeLocal = (iso?: string) => {
  if (!iso) return '';
  const date = new Date(iso);
  const offsetMs = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
};

const fromDateTimeLocal = (value: string) => (value ? new Date(value).toISOString() : undefined);

/** استخراج أوقات الشفت من إعدادات النظام العامة مباشرة */
const resolveShiftTimes = (
  emp: EmployeeDocument,
  settings: GeneralSettingsDocument | null
) => {
  const shiftType = emp.shiftType || settings?.shiftType || 'morning';
  const morningSettings = settings?.shifts?.morning;
  const eveningSettings = settings?.shifts?.evening;

  const eveningStart = eveningSettings?.workStartTime || '12:00';
  const eveningEnd = eveningSettings?.workEndTime || '20:00';
  const morningStart = morningSettings?.workStartTime || '09:00';
  const morningEnd = morningSettings?.workEndTime || '18:00';

  if (shiftType === 'evening') {
    return {
      shiftType: 'evening' as ShiftType,
      scheduledStartTime: eveningStart,
      scheduledEndTime: eveningEnd,
    };
  }

  return {
    shiftType: 'morning' as ShiftType,
    scheduledStartTime: morningStart,
    scheduledEndTime: morningEnd,
  };
};

export const Attendance: React.FC = () => {
  const [employees, setEmployees] = useState<EmployeeDocument[]>([]);
  const [attendance, setAttendance] = useState<AttendanceDocument[]>([]);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [dateFilter, setDateFilter] = useState(new Date().toISOString().split('T')[0]);
  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [appliedSearchTerm, setAppliedSearchTerm] = useState('');
  const [appliedDepartmentFilter, setAppliedDepartmentFilter] = useState('');
  const [loading, setLoading] = useState(true);

  // Manual Edit Modal
  const [editingRecord, setEditingRecord] = useState<AttendanceDocument | null>(null);
  const [manualCheckIn, setManualCheckIn] = useState('');
  const [manualCheckOut, setManualCheckOut] = useState('');
  const [manualStatus, setManualStatus] = useState<AttendanceStatus>('present');
  const [manualAllowMinorOvertime, setManualAllowMinorOvertime] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  // Delete modal
  const [deleteTarget, setDeleteTarget] = useState<AttendanceDocument | null>(null);

  // Quick Bulk Attendance Modal State & Selection
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [isAccountingGuideOpen, setIsAccountingGuideOpen] = useState(false);
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
  const [shiftUpdatingEmpId, setShiftUpdatingEmpId] = useState<string | null>(null);

  // Tab State: 'daily' (Live Punch Log) vs 'monthly' (Monthly Hours & Quick Action Hub)
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = (searchParams.get('tab') === 'monthly' ? 'monthly' : 'daily') as 'daily' | 'monthly';

  const handleTabChange = (tab: 'daily' | 'monthly') => {
    if (tab === 'monthly') {
      setSearchParams({ tab: 'monthly' });
    } else {
      setSearchParams({});
    }
  };

  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const { settings } = useSettings();
  const canCreateAttendance = hasPermission('attendance.create');
  const canEditAttendance = hasPermission('attendance.edit');
  const canDeleteAttendance = hasPermission('attendance.delete');

  const applyFilters = () => {
    setAppliedSearchTerm(searchTerm.trim());
    setAppliedDepartmentFilter(departmentFilter);
    setSelectedDate(dateFilter);
  };

  const fetchData = async () => {
    // الموظفون لا يتغيرون عند تغيير التاريخ؛ إبقاء الشاشة ظاهرة يمنع وميض
    // شاشة التحميل الطويلة، بينما يتم تحديث سجلات اليوم فقط.
    const shouldShowPageLoading = employees.length === 0;
    if (shouldShowPageLoading) setLoading(true);
    try {
      const [employeesResult, attendanceResult] = await Promise.allSettled([
        employees.length > 0 ? Promise.resolve(employees) : dbService.getEmployees(),
        dbService.getAttendance(selectedDate),
      ]);

      if (employeesResult.status === 'fulfilled') {
        setEmployees(employeesResult.value.filter((e) => e.status === 'active'));
      } else {
        console.error('Error fetching employees:', employeesResult.reason);
      }

      if (attendanceResult.status === 'fulfilled') {
        const recalculatedAttendance = attendanceResult.value.map((record) => {
          if (!record.checkIn || !record.checkOut) return record;
          const metrics = calculateAttendanceMetrics({
            date: record.date,
            checkIn: record.checkIn,
            checkOut: record.checkOut,
            scheduledStartTime: record.scheduledStartTime,
            scheduledEndTime: record.scheduledEndTime,
            temporaryExits: record.temporaryExits,
            allowMinorOvertime: record.allowMinorOvertime,
            dailyWorkingHours: settings?.dailyWorkingHours || 8,
          });
          return { ...record, ...metrics };
        });
        setAttendance(recalculatedAttendance);
      } else {
        // لا نحجب قائمة الموظفين إذا تعذر تحميل سجل اليوم فقط.
        console.error('Error fetching attendance data:', attendanceResult.reason);
      }
    } catch (error) {
      console.error('Error fetching attendance data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // لا تعرض سجلات اليوم السابق أثناء جلب اليوم الجديد.
    setAttendance([]);
    fetchData();
  }, [selectedDate]);

  const createAudit = (
    action: AttendanceAuditLog['action'],
    before: Partial<AttendanceDocument>,
    after: Partial<AttendanceDocument>,
    reason?: string
  ): AttendanceAuditLog => ({
    id: `audit_${Date.now()}`,
    action,
    changedBy: 'system',
    changedAt: new Date().toISOString(),
    before,
    after,
    ...(reason !== undefined && { reason }),
  });

  // Toggle selection
  const handleToggleSelectEmployee = (id: string) => {
    setSelectedEmployeeIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllFiltered = () => {
    if (selectedEmployeeIds.length === filteredEmployees.length) {
      setSelectedEmployeeIds([]);
    } else {
      setSelectedEmployeeIds(filteredEmployees.map((e) => e.id));
    }
  };

  const handleSelectUnattendedOnly = () => {
    const attendedEmpIds = new Set(attendance.map((a) => a.employeeId));
    const unattended = filteredEmployees
      .filter((e) => !attendedEmpIds.has(e.id))
      .map((e) => e.id);
    setSelectedEmployeeIds(unattended);
  };

  // Direct Shift Switcher from Table or Card
  const handleUpdateEmployeeShift = async (emp: EmployeeDocument, newShift: ShiftType) => {
    if (!canEditAttendance) {
      showToast('error', 'لا تملك صلاحية تعديل وردية الموظف');
      return;
    }
    if (emp.shiftType === newShift) return;
    setShiftUpdatingEmpId(emp.id);
    try {
      await dbService.updateEmployee(emp.id, { shiftType: newShift });

      // If employee already has attendance record for selectedDate, update shift in record as well
      const existingRecord = attendance.find((a) => a.employeeId === emp.id);
      if (existingRecord) {
        const shiftSettings = settings?.shifts?.[newShift];
        const st =
          emp.shiftStartTime ||
          shiftSettings?.workStartTime ||
          (newShift === 'evening' ? '12:00' : '09:00');
        const et =
          emp.shiftEndTime ||
          shiftSettings?.workEndTime ||
          (newShift === 'evening' ? '20:00' : '18:00');
        const updatedAtt: AttendanceDocument = {
          ...existingRecord,
          shiftType: newShift,
          scheduledStartTime: st,
          scheduledEndTime: et,
          updatedAt: new Date().toISOString(),
        };
        await dbService.recordAttendance(updatedAtt);
      }

      setEmployees((prev) =>
        prev.map((e) => (e.id === emp.id ? { ...e, shiftType: newShift } : e))
      );
      if (existingRecord) {
        setAttendance((prev) =>
          prev.map((a) => (a.employeeId === emp.id ? { ...a, shiftType: newShift } : a))
        );
      }

      showToast(
        'success',
        'تم تغيير الوردية',
        `${emp.fullName} - ${newShift === 'evening' ? 'دوام مسائي' : 'دوام صباحي'}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `فشل تحديث الوردية: ${msg}`);
    } finally {
      setShiftUpdatingEmpId(null);
    }
  };

  // One-click Bulk Check-in for selected employees
  const handleBulkQuickCheckIn = async () => {
    if (!canCreateAttendance) {
      showToast('error', 'لا تملك صلاحية تسجيل الحضور');
      return;
    }
    if (selectedEmployeeIds.length === 0) return;

    const targetEmployees = employees.filter((e) => selectedEmployeeIds.includes(e.id));
    const todayStr = new Date().toISOString().split('T')[0];
    const isToday = selectedDate === todayStr;
    const nowIso = new Date().toISOString();

    const newRecords: AttendanceDocument[] = targetEmployees.map((emp) => {
      const { shiftType, scheduledStartTime, scheduledEndTime } = resolveShiftTimes(emp, settings);
      const checkInIso = isToday
        ? nowIso
        : (() => {
            const [year, month, day] = selectedDate.split('-').map(Number);
            const [h, m] = (scheduledStartTime || '09:00').split(':').map(Number);
            return new Date(year, month - 1, day, h, m, 0, 0).toISOString();
          })();

      return {
        id: `${emp.id}_${selectedDate}`,
        employeeId: emp.id,
        employeeName: emp.fullName,
        date: selectedDate,
        checkIn: checkInIso,
        workingHours: 0,
        status: 'present',
        shiftType,
        scheduledStartTime,
        scheduledEndTime,
        temporaryExits: [],
        createdAt: nowIso,
        updatedAt: nowIso,
        auditTrail: [createAudit('check_in', {}, { checkIn: checkInIso, status: 'present', shiftType })],
      };
    });

    try {
      await dbService.recordAttendanceBatch(newRecords);
      showToast('success', 'تم تسجيل الحضور الجماعي', `تم تحضير ${newRecords.length} موظف بنجاح`);
      setSelectedEmployeeIds([]);
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `فشل التحضير الجماعي: ${msg}`);
    }
  };

  // Direct manual actions (one-click buttons)
  const handleQuickCheckIn = async (emp: EmployeeDocument) => {
    if (!canCreateAttendance) {
      showToast('error', 'لا تملك صلاحية تسجيل الحضور');
      return;
    }
    const { shiftType, scheduledStartTime, scheduledEndTime } = resolveShiftTimes(emp, settings);
    const todayStr = new Date().toISOString().split('T')[0];
    const isToday = selectedDate === todayStr;
    const checkInIso = isToday
      ? new Date().toISOString()
      : (() => {
          const [year, month, day] = selectedDate.split('-').map(Number);
          const [h, m] = (scheduledStartTime || '09:00').split(':').map(Number);
          return new Date(year, month - 1, day, h, m, 0, 0).toISOString();
        })();

    const nowIso = new Date().toISOString();
    const metrics = calculateAttendanceMetrics({
      date: selectedDate,
      checkIn: checkInIso,
      scheduledStartTime,
      scheduledEndTime,
      temporaryExits: [],
      allowMinorOvertime: !!emp.allowMinorOvertime,
      dailyWorkingHours: settings?.dailyWorkingHours || 8,
    });

    const newRecord: AttendanceDocument = {
      id: `${emp.id}_${selectedDate}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      date: selectedDate,
      checkIn: checkInIso,
      workingHours: 0,
      lateMinutes: metrics.lateMinutes,
      lateDeductionHours: metrics.lateDeductionHours,
      allowMinorOvertime: !!emp.allowMinorOvertime,
      status: metrics.lateMinutes > 30 ? 'late' : 'present',
      shiftType,
      scheduledStartTime,
      scheduledEndTime,
      temporaryExits: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      auditTrail: [createAudit('check_in', {}, { checkIn: checkInIso, status: 'present', shiftType })],
    };

    try {
      await dbService.recordAttendance(newRecord);
      const lateMsg = metrics.lateMinutes > 0 ? ` (تأخير ${metrics.lateMinutes} دقيقة)` : '';
      showToast('success', 'تم تسجيل الدخول', `${emp.fullName} - حاضر${lateMsg}`);
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `فشل تسجيل الحضور: ${msg}`);
    }
  };

  const handleQuickTemporaryExit = async (record: AttendanceDocument) => {
    if (!canCreateAttendance) {
      showToast('error', 'لا تملك صلاحية تسجيل الخروج المؤقت');
      return;
    }
    const nowIso = new Date().toISOString();
    const newExit: TemporaryExitRecord = {
      id: `exit_${Date.now()}`,
      exitTime: nowIso,
    };

    const updated: AttendanceDocument = {
      ...record,
      status: 'temporary_exit',
      temporaryExits: [...(record.temporaryExits || []), newExit],
      updatedAt: nowIso,
      auditTrail: [
        ...(record.auditTrail || []),
        createAudit('temporary_exit', { status: record.status }, { status: 'temporary_exit' }),
      ],
    };

    try {
      await dbService.recordAttendance(updated);
      showToast('success', 'تم تسجيل الخروج المؤقت', record.employeeName);
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `فشل الخروج المؤقت: ${msg}`);
    }
  };

  const handleQuickTemporaryReturn = async (record: AttendanceDocument) => {
    if (!canCreateAttendance) {
      showToast('error', 'لا تملك صلاحية تسجيل العودة');
      return;
    }
    const nowIso = new Date().toISOString();
    const updatedExits = [...(record.temporaryExits || [])];
    const openExitIdx = updatedExits.findIndex((e) => !e.returnTime);

    if (openExitIdx !== -1) {
      updatedExits[openExitIdx] = {
        ...updatedExits[openExitIdx],
        returnTime: nowIso,
      };
    } else {
      updatedExits.push({
        id: `exit_${Date.now()}`,
        exitTime: record.updatedAt || nowIso,
        returnTime: nowIso,
      });
    }

    const updated: AttendanceDocument = {
      ...record,
      status: 'present',
      temporaryExits: updatedExits,
      updatedAt: nowIso,
      auditTrail: [
        ...(record.auditTrail || []),
        createAudit('temporary_return', { status: record.status }, { status: 'present' }),
      ],
    };

    try {
      await dbService.recordAttendance(updated);
      showToast('success', 'تم تسجيل العودة للعمل', record.employeeName);
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `فشل تسجيل العودة: ${msg}`);
    }
  };

  const handleQuickCheckOut = async (record: AttendanceDocument) => {
    if (!canCreateAttendance) {
      showToast('error', 'لا تملك صلاحية تسجيل الانصراف');
      return;
    }
    const nowIso = new Date().toISOString();
    const metrics = calculateAttendanceMetrics({
      date: record.date,
      checkIn: record.checkIn,
      checkOut: nowIso,
      scheduledStartTime: record.scheduledStartTime,
      scheduledEndTime: record.scheduledEndTime,
      temporaryExits: record.temporaryExits,
      allowMinorOvertime: record.allowMinorOvertime,
      dailyWorkingHours: settings?.dailyWorkingHours || 8,
    });

    const updated: AttendanceDocument = {
      ...record,
      checkOut: nowIso,
      status: 'checked_out',
      workingHours: metrics.workingHours,
      lateMinutes: metrics.lateMinutes,
      lateDeductionHours: metrics.lateDeductionHours,
      overtimeMinutes: metrics.overtimeMinutes,
      overtimeHours: metrics.overtimeHours,
      updatedAt: nowIso,
      auditTrail: [
        ...(record.auditTrail || []),
        createAudit('check_out', { checkOut: record.checkOut }, { checkOut: nowIso, status: 'checked_out' }),
      ],
    };

    try {
      await dbService.recordAttendance(updated);
      const ovText = metrics.overtimeHours > 0 ? ` + إضافي ${metrics.overtimeHours} س` : '';
      showToast('success', 'تم تسجيل الانصراف', `${record.employeeName} (${metrics.workingHours} ساعة${ovText})`);
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `فشل تسجيل الانصراف: ${msg}`);
    }
  };

  const handleOpenManualEdit = (record: AttendanceDocument) => {
    if (!canEditAttendance) {
      showToast('error', 'لا تملك صلاحية تعديل سجل الحضور');
      return;
    }
    setEditingRecord(record);
    setManualCheckIn(toDateTimeLocal(record.checkIn));
    setManualCheckOut(toDateTimeLocal(record.checkOut));
    setManualStatus(record.status);
    setManualAllowMinorOvertime(!!record.allowMinorOvertime);
    setOverrideReason(record.overrideReason || '');
  };

  const handleSaveManualEdit = async () => {
    if (!editingRecord) return;
    const checkIn = fromDateTimeLocal(manualCheckIn) || editingRecord.checkIn;
    const checkOut = fromDateTimeLocal(manualCheckOut);
    const metrics = calculateAttendanceMetrics({
      date: editingRecord.date,
      checkIn,
      checkOut,
      scheduledStartTime: editingRecord.scheduledStartTime,
      scheduledEndTime: editingRecord.scheduledEndTime,
      temporaryExits: editingRecord.temporaryExits,
      allowMinorOvertime: manualAllowMinorOvertime,
      dailyWorkingHours: settings?.dailyWorkingHours || 8,
    });

    const updated: AttendanceDocument = {
      ...editingRecord,
      checkIn,
      checkOut,
      status: manualStatus,
      workingHours: metrics.workingHours,
      lateMinutes: metrics.lateMinutes,
      lateDeductionHours: metrics.lateDeductionHours,
      overtimeMinutes: metrics.overtimeMinutes,
      overtimeHours: metrics.overtimeHours,
      allowMinorOvertime: manualAllowMinorOvertime,
      isManualOverride: true,
      overrideReason,
      updatedAt: new Date().toISOString(),
      auditTrail: [
        ...(editingRecord.auditTrail || []),
        createAudit(
          'manual_override',
          { checkIn: editingRecord.checkIn, checkOut: editingRecord.checkOut, status: editingRecord.status },
          { checkIn, checkOut, status: manualStatus },
          overrideReason
        ),
      ],
    };

    try {
      await dbService.recordAttendance(updated);
      showToast('success', 'تم حفظ التعديل اليدوي');
      setEditingRecord(null);
      await fetchData();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      showToast('error', `فشل حفظ التعديل: ${msg}`);
    }
  };

  const confirmDeleteAttendance = async () => {
    if (!deleteTarget) return;
    try {
      await dbService.deleteAttendance(deleteTarget.id);
      showToast('success', 'تم حذف سجل الحضور');
      setDeleteTarget(null);
      await fetchData();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      showToast('error', `فشل الحذف: ${msg}`);
    }
  };

  const filteredEmployees = employees.filter(
    (emp) =>
      (emp.fullName.toLowerCase().includes(appliedSearchTerm.toLowerCase()) ||
        emp.employeeNo.toLowerCase().includes(appliedSearchTerm.toLowerCase())) &&
      (!appliedDepartmentFilter || emp.department === appliedDepartmentFilter)
  );
  const departments = Array.from(new Set(employees.map((emp) => emp.department).filter(Boolean))).sort();

  // Stats calculation
  const presentList = attendance.filter((a) => a.status === 'present');
  const tempExitList = attendance.filter((a) => a.status === 'temporary_exit');
  const checkedOutList = attendance.filter((a) => a.status === 'checked_out');
  const absentCount = Math.max(0, employees.length - (presentList.length + tempExitList.length + checkedOutList.length));

  return (
    <div className="space-y-6">
      {/* Top Header & Primary Actions - ALWAYS VISIBLE AT THE VERY TOP */}
      <div className="bg-white p-4 sm:p-5 rounded-3xl border border-brand-100 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-brand-950 flex items-center gap-2.5">
            <span>سجل الدوام والتحضير اليومي</span>
          </h1>
          <p className="text-xs text-brand-600 mt-1">
            إدارة وتوثيق الحضور والانصراف وتحديد الورديات واحتساب التأخير والإضافي
          </p>
        </div>

        {/* Date Selector & Primary Action Buttons */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <span className="absolute inset-y-0 right-0 pr-3 flex items-center text-brand-600 pointer-events-none">
              <Calendar size={16} />
            </span>
            <input
              type="date"
              className="py-2.5 pr-9 pl-4 bg-gray-50 border border-brand-200 rounded-2xl text-xs font-bold text-gray-800 focus:outline-hidden focus:ring-2 focus:ring-brand-500 shadow-xs cursor-pointer"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
          </div>

          {/* Big Prominent Quick Attendance Button */}
          <button
            type="button"
            onClick={() => setIsBulkModalOpen(true)}
            className="flex-1 sm:flex-initial py-2.5 px-5 rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 hover:from-emerald-700 hover:to-teal-800 text-white font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-700/25 hover:shadow-xl transition-all cursor-pointer active:scale-95 border-2 border-emerald-400/50"
          >
            <Sparkles size={18} className="text-emerald-200 animate-bounce" />
            <span>⚡ تحضير سريع وشامل</span>
            {absentCount > 0 && (
              <span className="px-2.5 py-0.5 rounded-full bg-white text-emerald-800 text-[11px] font-black shadow-xs">
                {absentCount} لم يحضروا
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setIsAccountingGuideOpen(true)}
            className="py-2.5 px-4 rounded-2xl bg-white border border-brand-200 text-brand-900 hover:bg-brand-50 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-xs transition-all cursor-pointer active:scale-95"
          >
            <BookOpen size={17} className="text-gold-600" />
            <span>الدليل المحاسبي</span>
          </button>
        </div>
      </div>

      {/* Top Tab Switcher: Mobile First Segmented Control */}
      <div className="flex items-center gap-2 p-1.5 bg-brand-50/70 rounded-2xl w-full sm:w-fit border border-brand-200/50 shadow-xs">
        <button
          type="button"
          onClick={() => handleTabChange('daily')}
          className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 py-2 px-4 rounded-xl font-bold text-xs transition cursor-pointer ${
            activeTab === 'daily'
              ? 'bg-white text-brand-950 shadow-sm border border-gray-200/60'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Calendar size={15} />
          <span>سجل التحضير اليومي والجدول</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabChange('monthly')}
          className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 py-2 px-4 rounded-xl font-bold text-xs transition cursor-pointer ${
            activeTab === 'monthly'
              ? 'bg-gradient-to-r from-brand-950 to-brand-900 text-gold-300 shadow-sm'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <BarChart3 size={15} className={activeTab === 'monthly' ? 'text-gold-400' : ''} />
          <span>مركز ساعات الشهر والتحكم الفوري</span>
        </button>
      </div>

      {activeTab === 'monthly' ? (
        <MonthlyHoursHub />
      ) : (
        <>


      {/* Floating Sticky Bulk Actions Toolbar */}
      {selectedEmployeeIds.length > 0 && (
        <div className="sticky top-3 z-30 bg-gradient-to-r from-brand-950 via-brand-900 to-brand-950 text-white p-3.5 sm:p-4 rounded-2xl shadow-2xl border border-gold-400/40 flex flex-wrap items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-xl bg-gold-400/20 text-gold-300 flex items-center justify-center font-black text-sm border border-gold-400/30">
              {selectedEmployeeIds.length}
            </span>
            <div className="text-xs">
              <span className="font-bold text-white text-sm">تم تحديد {selectedEmployeeIds.length} موظف</span>
              <span className="text-brand-300 block text-[11px] mt-0.5">تاريخ التحضير: {selectedDate}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleBulkQuickCheckIn}
              className="py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
            >
              <CheckCheck size={14} />
              <span>تحضير فوري للمحددين</span>
            </button>

            <button
              type="button"
              onClick={() => setIsBulkModalOpen(true)}
              className="py-2 px-3.5 rounded-xl bg-gradient-to-r from-gold-500 to-amber-500 hover:from-gold-600 hover:to-amber-600 text-brand-950 font-bold text-xs flex items-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
            >
              <Sparkles size={14} />
              <span>تخصيص الوردية والتوقيت بالمودال</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedEmployeeIds([])}
              className="py-2 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-gray-300 font-bold text-xs transition cursor-pointer"
            >
              إلغاء التحديد
            </button>
          </div>
        </div>
      )}

      {/* Stats Cards Row (Mobile Grid) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-emerald-100 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <UserCheck size={20} />
          </div>
          <div>
            <span className="text-[10px] text-gray-500 font-bold block">الحاضرين الآن</span>
            <span className="text-lg font-black text-emerald-700">{presentList.length}</span>
          </div>
        </div>

        <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-amber-100 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <ArrowRightLeft size={20} />
          </div>
          <div>
            <span className="text-[10px] text-gray-500 font-bold block">في خروج مؤقت</span>
            <span className="text-lg font-black text-amber-700">{tempExitList.length}</span>
          </div>
        </div>

        <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-gray-200 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gray-100 text-gray-700 flex items-center justify-center shrink-0">
            <LogOut size={20} />
          </div>
          <div>
            <span className="text-[10px] text-gray-500 font-bold block">تم الانصراف</span>
            <span className="text-lg font-black text-gray-800">{checkedOutList.length}</span>
          </div>
        </div>

        <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-red-100 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
            <UserX size={20} />
          </div>
          <div>
            <span className="text-[10px] text-gray-500 font-bold block">لم يحضروا بعد</span>
            <span className="text-lg font-black text-red-700">{absentCount}</span>
          </div>
        </div>
      </div>

      {/* Search Input Filter & Quick Selection Shortcuts */}
      <div className="bg-white p-3.5 rounded-2xl border border-brand-100 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1">
          <span className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-gray-400 pointer-events-none">
            <Search size={16} />
          </span>
          <input
            type="text"
            placeholder="بحث باسم الموظف أو رقمه الوظيفي..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full py-2.5 pr-10 pl-4 bg-gray-50/70 border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-brand-500 focus:bg-white text-right transition-all"
          />
        </div>

        <select
          value={departmentFilter}
          onChange={(e) => setDepartmentFilter(e.target.value)}
          className="py-2.5 px-3 bg-gray-50/70 border border-gray-200 rounded-xl text-xs font-bold text-gray-700 focus:ring-2 focus:ring-brand-500 focus:bg-white"
          aria-label="فلترة حسب القسم"
        >
          <option value="">كل الأقسام</option>
          {departments.map((department) => (
            <option key={department} value={department}>{department}</option>
          ))}
        </select>

        <button
          type="button"
          onClick={applyFilters}
          className="py-2.5 px-4 rounded-xl bg-brand-950 hover:bg-brand-900 text-white font-black text-xs flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm"
        >
          <Search size={15} />
          <span>بحث</span>
        </button>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsBulkModalOpen(true)}
            className="py-2 px-3.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white font-black text-xs flex items-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95 border border-emerald-400/40"
          >
            <Sparkles size={14} className="text-emerald-200 animate-pulse" />
            <span>⚡ حضور سريع وجماعي</span>
          </button>

          <button
            type="button"
            onClick={handleSelectAllFiltered}
            className="py-2 px-3 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-700 font-bold text-xs transition cursor-pointer"
          >
            {selectedEmployeeIds.length === filteredEmployees.length && filteredEmployees.length > 0
              ? 'إلغاء تحديد الكل'
              : `تحديد الكل (${filteredEmployees.length})`}
          </button>

          <button
            type="button"
            onClick={handleSelectUnattendedOnly}
            className="py-2 px-3 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold text-xs transition cursor-pointer"
          >
            تحديد غير المحضرين ({absentCount})
          </button>
        </div>
      </div>

      {/* Main Content Area: Responsive Mobile Cards + Desktop Table */}
      {loading ? (
        <LoadingState
          message="جارٍ تحميل سجلات الدوام وبصمات الموظفين..."
          subMessage="تتم مزامنة أوقات الحضور والانصراف والخروج المؤقت لحظياً"
          variant="skeleton"
          rows={4}
        />
      ) : filteredEmployees.length === 0 ? (
        <div className="bg-white rounded-3xl p-8 text-center border border-brand-100 shadow-xs">
          <AlertCircle size={36} className="text-brand-300 mx-auto mb-2" />
          <p className="font-bold text-gray-700 text-sm">لا يوجد موظفون مطابقون لبحثك</p>
          <span className="text-xs text-gray-400 mt-1 block">تأكد من وجود موظفين نشطين في النظام</span>
        </div>
      ) : (
        <>
          {/* MOBILE CARDS VIEW (block on small screens, hidden on sm+) */}
          <div className="block sm:hidden space-y-3">
            {filteredEmployees.map((emp) => {
              const rec = attendance.find((a) => a.employeeId === emp.id);
              const isSelected = selectedEmployeeIds.includes(emp.id);
              const { scheduledStartTime: st, scheduledEndTime: et } = resolveShiftTimes(emp, settings);
              const shiftTimes = `${st} - ${et}`;
              const exitsCount = rec?.temporaryExits?.length || 0;

              return (
                <div
                  key={emp.id}
                  className={`bg-white rounded-2xl border p-4 shadow-xs space-y-3 transition-all ${
                    isSelected ? 'border-brand-500 ring-2 ring-brand-500/20 bg-brand-50/20' : 'border-brand-100'
                  }`}
                >
                  {/* Top row: Checkbox + Avatar + Name + Status */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectEmployee(emp.id)}
                        className="w-4 h-4 rounded text-brand-900 focus:ring-brand-500 cursor-pointer accent-brand-900 shrink-0"
                      />
                      <div className="w-10 h-10 rounded-xl bg-brand-900 text-gold-400 flex items-center justify-center font-bold text-sm shrink-0 border border-gold-400/30">
                        {emp.fullName.charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm text-gray-900 truncate leading-snug">{emp.fullName}</h3>
                        <div className="flex items-center gap-1.5 text-[11px] text-gray-500">
                          <span>{emp.employeeNo}</span>
                          <span>•</span>
                          <span>{emp.jobTitle}</span>
                        </div>
                      </div>
                    </div>

                    <span
                      className={`text-[10px] font-bold px-2.5 py-1 rounded-full border shrink-0 ${
                        rec ? statusClass[rec.status] : 'bg-gray-50 text-gray-500 border-gray-200'
                      }`}
                    >
                      {rec ? statusLabel[rec.status] : 'لم يحضر'}
                    </span>
                  </div>

                  {/* Interactive Shift Selector Row (Mobile) */}
                  <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-gray-50/80 border border-gray-100">
                    <div className="flex items-center gap-1 text-[11px] font-bold text-gray-700">
                      <span>الوردية:</span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div className="inline-flex items-center p-0.5 rounded-lg bg-gray-200/60 border border-gray-200">
                        <button
                          type="button"
                          disabled={!canEditAttendance || shiftUpdatingEmpId === emp.id}
                          onClick={() => handleUpdateEmployeeShift(emp, 'morning')}
                          className={`flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold transition-all cursor-pointer ${
                            emp.shiftType === 'evening'
                              ? 'text-gray-600 hover:text-gray-900'
                              : 'bg-amber-500 text-white shadow-xs'
                          }`}
                        >
                          <Sun size={10} />
                          <span>صباحي</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canEditAttendance || shiftUpdatingEmpId === emp.id}
                          onClick={() => handleUpdateEmployeeShift(emp, 'evening')}
                          className={`flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold transition-all cursor-pointer ${
                            emp.shiftType === 'evening'
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          <Moon size={10} />
                          <span>مسائي</span>
                        </button>
                      </div>

                      <span className="text-[10px] text-gray-500 font-mono" dir="ltr">
                        {shiftTimes}
                      </span>
                    </div>
                  </div>

                  {/* Time Summary Row */}
                  {rec && (
                    <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-gray-50 text-[10px] text-gray-600 border border-gray-100">
                      <div>
                        <span className="text-gray-400 block mb-0.5">الحضور:</span>
                        <span className="font-bold text-gray-800">
                          {rec.checkIn ? new Date(rec.checkIn).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }) : '—'}
                        </span>
                      </div>

                      <div>
                        <span className="text-gray-400 block mb-0.5">خروج مؤقت:</span>
                        <span className="font-bold text-amber-700">
                          {exitsCount > 0 ? `${exitsCount} مرات` : '—'}
                        </span>
                      </div>

                      <div>
                        <span className="text-gray-400 block mb-0.5">الانصراف:</span>
                        <span className="font-bold text-gray-800">
                          {rec.checkOut
                            ? new Date(rec.checkOut).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' })
                            : '—'}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Late / Overtime tags on mobile */}
                  {rec && ((rec.lateMinutes || 0) > 0 || (rec.overtimeHours || 0) > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 px-1 text-[10px]">
                      {(rec.lateMinutes || 0) > 0 && (
                        <span className={`px-2 py-0.5 rounded font-bold ${
                          (rec.lateMinutes || 0) > 30 ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-amber-50 text-amber-700 border border-amber-200'
                        }`}>
                          تأخير {rec.lateMinutes} دقيقة {(rec.lateDeductionHours || 0) > 0 && `(خصم ${rec.lateDeductionHours} س)`}
                        </span>
                      )}
                      {(rec.overtimeHours || 0) > 0 && (
                        <span className="px-2 py-0.5 rounded font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          + إضافي {rec.overtimeHours} ساعة
                        </span>
                      )}
                    </div>
                  )}

                  {/* Action Buttons Row */}
                  <div className="flex items-center gap-2 pt-1 border-t border-gray-100">
                    {!rec ? (
                      <button
                        type="button"
                        onClick={() => handleQuickCheckIn(emp)}
                        className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer"
                      >
                        <UserCheck size={15} />
                        <span>تسجيل حضور</span>
                      </button>
                    ) : rec.status === 'present' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleQuickTemporaryExit(rec)}
                          className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs flex items-center justify-center gap-1 shadow-xs transition-all cursor-pointer"
                        >
                          <ArrowRightLeft size={14} />
                          <span>خروج مؤقت</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQuickCheckOut(rec)}
                          className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center justify-center gap-1 shadow-xs transition-all cursor-pointer"
                        >
                          <LogOut size={14} />
                          <span>انصراف</span>
                        </button>
                      </>
                    ) : rec.status === 'temporary_exit' ? (
                      <button
                        type="button"
                        onClick={() => handleQuickTemporaryReturn(rec)}
                        className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer"
                      >
                        <CheckCircle2 size={15} />
                        <span>تسجيل العودة للعمل</span>
                      </button>
                    ) : (
                      <span className="flex-1 text-center py-1.5 text-xs text-gray-500 font-semibold bg-gray-100 rounded-xl">
                        أتم دوام اليوم ({rec.workingHours} ساعة)
                      </span>
                    )}

                    {rec && (
                      <div className="flex items-center gap-1">
                        {canEditAttendance && (
                          <button
                            type="button"
                            onClick={() => handleOpenManualEdit(rec)}
                            className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 transition-all cursor-pointer"
                            title="تعديل"
                          >
                            <Edit size={14} />
                          </button>
                        )}
                        {canDeleteAttendance && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(rec)}
                            className="p-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 transition-all cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* DESKTOP & TABLET TABLE VIEW (hidden on sm-, block on sm+) */}
          <div className="hidden sm:block bg-white rounded-3xl border border-brand-100 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-brand-100 bg-brand-50/40 text-brand-900 font-bold text-xs">
                    <th className="p-4 w-12 text-center">#</th>
                    <th className="p-4 w-12 text-center">
                      <input
                        type="checkbox"
                        checked={filteredEmployees.length > 0 && selectedEmployeeIds.length === filteredEmployees.length}
                        onChange={handleSelectAllFiltered}
                        className="w-4 h-4 rounded text-brand-900 focus:ring-brand-500 cursor-pointer accent-brand-900"
                        title="تحديد الكل"
                      />
                    </th>
                    <th className="p-4">الموظف</th>
                    <th className="p-4">الجدول المعتمد (الوردية)</th>
                    <th className="p-4">وقت الحضور</th>
                    <th className="p-4">الخروج المؤقت</th>
                    <th className="p-4">وقت الانصراف</th>
                    <th className="p-4">ساعات العمل</th>
                    <th className="p-4">التأخير / الإضافي</th>
                    <th className="p-4">الحالة</th>
                    <th className="p-4 text-center">الإجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-50 text-xs">
                  {filteredEmployees.map((emp, index) => {
                    const rec = attendance.find((a) => a.employeeId === emp.id);
                    const isSelected = selectedEmployeeIds.includes(emp.id);
                    const { scheduledStartTime: st2, scheduledEndTime: et2 } = resolveShiftTimes(emp, settings);
                    const shiftTimes = `${st2} - ${et2}`;
                    const exits = rec?.temporaryExits || [];

                    return (
                      <tr
                        key={emp.id}
                        className={`transition-all ${
                          isSelected ? 'bg-brand-50/40' : 'hover:bg-brand-50/20'
                        }`}
                      >
                        <td className="p-4 text-center font-black text-brand-400">{index + 1}</td>
                        {/* Multi-select checkbox */}
                        <td className="p-4 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleSelectEmployee(emp.id)}
                            className="w-4 h-4 rounded text-brand-900 focus:ring-brand-500 cursor-pointer accent-brand-900"
                          />
                        </td>

                        {/* Employee Details */}
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            <div className="w-9 h-9 rounded-xl bg-brand-900 text-gold-400 flex items-center justify-center font-bold text-xs shrink-0 border border-gold-400/20">
                              {emp.fullName.charAt(0)}
                            </div>
                            <div>
                              <p className="font-bold text-gray-900">{emp.fullName}</p>
                              <span className="text-[10px] text-gray-400 block">{emp.employeeNo} • {emp.jobTitle}</span>
                            </div>
                          </div>
                        </td>

                        {/* Schedule from Employee - Interactive Shift Switcher */}
                        <td className="p-4">
                          <div className="space-y-1.5">
                            <div className="inline-flex items-center p-0.5 rounded-xl bg-gray-100 border border-gray-200">
                              <button
                                type="button"
                                disabled={!canEditAttendance || shiftUpdatingEmpId === emp.id}
                                onClick={() => handleUpdateEmployeeShift(emp, 'morning')}
                                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                                  emp.shiftType === 'evening'
                                    ? 'text-gray-500 hover:text-gray-800'
                                    : 'bg-amber-500 text-white shadow-xs'
                                }`}
                                title="تغيير الدوام إلى صباحي"
                              >
                                <Sun size={11} />
                                <span>صباحي</span>
                              </button>

                              <button
                                type="button"
                                disabled={!canEditAttendance || shiftUpdatingEmpId === emp.id}
                                onClick={() => handleUpdateEmployeeShift(emp, 'evening')}
                                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                                  emp.shiftType === 'evening'
                                    ? 'bg-indigo-600 text-white shadow-xs'
                                    : 'text-gray-500 hover:text-gray-800'
                                }`}
                                title="تغيير الدوام إلى مسائي"
                              >
                                <Moon size={11} />
                                <span>مسائي</span>
                              </button>
                            </div>
                            <span className="text-[10px] text-gray-500 font-mono block" dir="ltr">
                              {shiftTimes}
                            </span>
                          </div>
                        </td>

                        {/* Check-in time */}
                        <td className="p-4">
                          {rec ? (
                            <span className="font-mono font-semibold text-gray-800" dir="ltr">
                              {rec.checkIn ? new Date(rec.checkIn).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }) : '—'}
                            </span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>

                        {/* Temporary exits */}
                        <td className="p-4">
                          {exits.length > 0 ? (
                            <div>
                              <span className="font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md text-[10px]">
                                {exits.length} مرات
                              </span>
                              {rec?.status === 'temporary_exit' && (
                                <span className="text-[10px] text-amber-600 block mt-0.5 font-semibold animate-pulse">
                                  بالخارج حالياً
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>

                        {/* Check-out time */}
                        <td className="p-4">
                          {rec?.checkOut ? (
                            <span className="font-mono font-semibold text-gray-800" dir="ltr">
                              {new Date(rec.checkOut).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>

                        {/* Working hours (pure data) */}
                        <td className="p-4">
                          {rec ? (
                            <span className="font-bold text-brand-900">
                              {rec.workingHours > 0 ? `${rec.workingHours} س` : 'جارٍ الاحتساب'}
                            </span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>

                        {/* Late & Overtime Breakdown */}
                        <td className="p-4">
                          {rec ? (
                            <div className="space-y-1">
                              {(rec.lateMinutes || 0) > 0 && (
                                <div className="flex items-center gap-1">
                                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                    (rec.lateMinutes || 0) > 30 ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'
                                  }`}>
                                    تأخير {rec.lateMinutes} د
                                    {(rec.lateDeductionHours || 0) > 0 && ` (خصم ${rec.lateDeductionHours} س)`}
                                  </span>
                                </div>
                              )}
                              {(rec.overtimeHours || 0) > 0 && (
                                <div className="flex items-center gap-1">
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                                    + إضافي {rec.overtimeHours} س
                                  </span>
                                </div>
                              )}
                              {!(rec.lateMinutes || 0) && !(rec.overtimeHours || 0) && (
                                <span className="text-gray-400 text-xs">—</span>
                              )}
                            </div>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>

                        {/* Status badge */}
                        <td className="p-4">
                          <span
                            className={`inline-block text-[10px] font-bold px-2.5 py-1 rounded-full border ${
                              rec ? statusClass[rec.status] : 'bg-gray-50 text-gray-500 border-gray-200'
                            }`}
                          >
                            {rec ? statusLabel[rec.status] : 'لم يحضر'}
                          </span>
                        </td>

                        {/* Action buttons */}
                        <td className="p-4 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {!rec ? (
                              <button
                                type="button"
                                onClick={() => handleQuickCheckIn(emp)}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                              >
                                <UserCheck size={13} />
                                <span>دخول</span>
                              </button>
                            ) : rec.status === 'present' ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleQuickTemporaryExit(rec)}
                                  className="px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 font-bold text-xs flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                                  title="خروج مؤقت"
                                >
                                  <ArrowRightLeft size={13} />
                                  <span>مؤقت</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleQuickCheckOut(rec)}
                                  className="px-2.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                                  title="انصراف نهائي"
                                >
                                  <LogOut size={13} />
                                  <span>انصراف</span>
                                </button>
                              </>
                            ) : rec.status === 'temporary_exit' ? (
                              <button
                                type="button"
                                onClick={() => handleQuickTemporaryReturn(rec)}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                              >
                                <CheckCircle2 size={13} />
                                <span>عودة</span>
                              </button>
                            ) : (
                              <span className="text-[11px] text-gray-500 font-medium px-2 py-1 bg-gray-100 rounded-lg">
                                منجز
                              </span>
                            )}

                            {rec && (
                              <>
                                {canEditAttendance && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenManualEdit(rec)}
                                    className="p-1.5 rounded-lg bg-gray-50 hover:bg-gray-100 text-gray-600 border border-gray-200 transition-all cursor-pointer"
                                    title="تعديل يدوي"
                                  >
                                    <Edit size={13} />
                                  </button>
                                )}
                                {canDeleteAttendance && (
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTarget(rec)}
                                    className="p-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 border border-red-100 transition-all cursor-pointer"
                                    title="حذف"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
        </>
      )}

      {/* Quick Bulk Attendance Modal */}
      {isAccountingGuideOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-brand-950/70 backdrop-blur-xs overflow-y-auto">
          <div className="bg-white rounded-3xl shadow-2xl border border-brand-100 max-w-4xl w-full overflow-hidden my-6">
            <div className="flex items-center justify-between px-5 sm:px-7 py-4 border-b border-brand-100 bg-gradient-to-l from-brand-950 to-brand-900 text-white">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-gold-400/20 text-gold-300 flex items-center justify-center">
                  <BookOpen size={21} />
                </div>
                <div>
                  <h2 className="font-black text-base sm:text-lg">الدليل المحاسبي للتحضير والرواتب</h2>
                  <p className="text-[11px] text-brand-200 mt-0.5">مرجع سريع لفهم أثر كل سجل على كشف الراتب</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAccountingGuideOpen(false)}
                className="p-2 rounded-xl hover:bg-white/10 text-brand-200 hover:text-white cursor-pointer"
                aria-label="إغلاق الدليل المحاسبي"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 sm:p-7 space-y-6 text-right max-h-[75vh] overflow-y-auto" dir="rtl">
              <div className="p-4 rounded-2xl bg-blue-50 border border-blue-100 flex gap-3 items-start">
                <Info size={19} className="text-blue-600 shrink-0 mt-0.5" />
                <p className="text-xs leading-6 text-blue-900">
                  كشف الراتب يعتمد على سجلات موثقة. الموظف الذي لم يتم تأكيد حضوره في التحضير الجماعي يُسجل غائباً،
                  بينما الموظف الذي لم ينتهِ تحضيره بعد يجب ألا يُغلق يومه قبل المراجعة.
                </p>
              </div>

              <section>
                <h3 className="font-black text-brand-950 text-sm mb-3">دورة السجل من الحضور إلى الراتب</h3>
                <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-[11px]">
                  {[
                    ['1', 'فتح اليوم', 'يتم اختيار التاريخ والموظفين النشطين.'],
                    ['2', 'تأكيد الحضور', 'حضور أو حضور جماعي مع أوقات الوردية.'],
                    ['3', 'تثبيت الغياب', 'غير المؤكد في التحضير الجماعي يحفظ كغائب.'],
                    ['4', 'مراجعة الشهر', 'تضاف الإجازات والخصومات والإضافي قبل التوليد.'],
                    ['5', 'توليد الكشف', 'يحسب الصافي ويحفظ نسخة محاسبية قابلة للاعتماد.'],
                  ].map(([number, title, description]) => (
                    <div key={number} className="rounded-2xl border border-gray-200 bg-gray-50 p-3">
                      <span className="w-6 h-6 rounded-full bg-brand-950 text-gold-300 flex items-center justify-center font-black mb-2">{number}</span>
                      <p className="font-black text-gray-800">{title}</p>
                      <p className="text-gray-500 leading-5 mt-1">{description}</p>
                    </div>
                  ))}
                </div>
              </section>

              <section>
                <h3 className="font-black text-brand-950 text-sm mb-3">أثر الحالات على الحساب</h3>
                <div className="overflow-hidden rounded-2xl border border-gray-200">
                  <table className="w-full text-[11px] text-right">
                    <thead className="bg-brand-50 text-brand-950">
                      <tr><th className="p-3">الحالة</th><th className="p-3">ما يتم حفظه</th><th className="p-3">الأثر على الراتب</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      <tr><td className="p-3 font-bold text-emerald-700">حاضر / تم الانصراف</td><td className="p-3">وقت الحضور والانصراف وساعات العمل</td><td className="p-3">لا يوجد خصم غياب</td></tr>
                      <tr><td className="p-3 font-bold text-red-700">غائب</td><td className="p-3">سجل غياب صريح بدون وقت دخول</td><td className="p-3">خصم يوم الغياب</td></tr>
                      <tr><td className="p-3 font-bold text-amber-700">تأخير</td><td className="p-3">دقائق التأخير وساعات الخصم</td><td className="p-3">خصم التأخير إذا تجاوز الحد المعتمد</td></tr>
                      <tr><td className="p-3 font-bold text-blue-700">إجازة معتمدة</td><td className="p-3">استثناء موثق قبل توليد الكشف</td><td className="p-3">لا تُعامل كغياب</td></tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-red-50 border border-red-100">
                  <h3 className="font-black text-red-900 text-sm mb-2">معادلات الخصم</h3>
                  <div className="space-y-2 text-xs text-red-900 leading-6">
                    <p><b>خصم الغياب:</b> الراتب الأساسي ÷ 26 × عدد أيام الغياب.</p>
                    <p><b>خصم التأخير:</b> ساعات الخصم × الأجر الأساسي بالساعة.</p>
                    <p><b>الأجر بالساعة:</b> الراتب الأساسي ÷ 26 ÷ ساعات العمل اليومية.</p>
                  </div>
                </div>
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-100">
                  <h3 className="font-black text-emerald-900 text-sm mb-2">معادلة الصافي</h3>
                  <p className="text-xs text-emerald-900 leading-7">
                    صافي الراتب = الأساسي + الإضافي + المكافآت − الخصومات − السلف والاستقطاعات.
                  </p>
                  <p className="text-[11px] text-emerald-800 mt-2">تأكد أن نوع الحركة المالية مصنف «خصم» وليس «مكافأة».</p>
                </div>
              </section>

              <section>
                <h3 className="font-black text-brand-950 text-sm mb-3">قائمة المراجعة قبل اعتماد الكشف</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-gray-700">
                  {[
                    'تأكد من تسجيل حضور جميع الموظفين أو تثبيت الغياب.',
                    'أدخل الإجازات والعطل قبل توليد كشف الرواتب.',
                    'راجع التأخير والإضافي والخصومات اليدوية للشهر.',
                    'أعد توليد المسودة بعد أي تعديل على الحضور أو الراتب.',
                    'لا تعتمد الكشف قبل مطابقة الإجمالي والصافي مع السجلات.',
                    'بعد الاعتماد استخدم تسوية راتب موثقة بدلاً من التعديل الصامت.',
                  ].map((item) => (
                    <div key={item} className="flex items-start gap-2 p-3 rounded-xl bg-gray-50 border border-gray-100">
                      <CheckCircle2 size={15} className="text-emerald-600 shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </section>

              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => setIsAccountingGuideOpen(false)}
                  className="py-2.5 px-6 rounded-xl bg-brand-950 text-white hover:bg-brand-900 font-bold text-xs cursor-pointer"
                >
                  فهمت، إغلاق الدليل
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <QuickBulkAttendanceModal
        isOpen={isBulkModalOpen}
        onClose={() => setIsBulkModalOpen(false)}
        selectedDate={selectedDate}
        employees={employees}
        attendance={attendance}
        preSelectedEmployeeIds={selectedEmployeeIds}
        settings={settings}
        onSuccess={async () => {
          setSelectedEmployeeIds([]);
          await fetchData();
        }}
      />

      {/* Manual Edit Modal */}
      {editingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-brand-950/60 backdrop-blur-xs overflow-y-auto">
          <div className="bg-white rounded-3xl shadow-2xl border border-brand-100 max-w-lg w-full overflow-hidden animate-fade-in my-8">
            <div className="flex items-center justify-between px-6 py-4 border-b border-brand-100 bg-brand-50/50">
              <div>
                <h3 className="font-bold text-gray-900 text-sm">تعديل سجل الدوام</h3>
                <p className="text-xs text-brand-600">{editingRecord.employeeName}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingRecord(null)}
                className="p-1.5 rounded-lg hover:bg-brand-100 text-gray-400 hover:text-gray-600 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-gray-700">توقيت الحضور (Check-in)</label>
                <input
                  type="datetime-local"
                  value={manualCheckIn}
                  onChange={(e) => setManualCheckIn(e.target.value)}
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-brand-500 text-right"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-gray-700">توقيت الانصراف (Check-out)</label>
                <input
                  type="datetime-local"
                  value={manualCheckOut}
                  onChange={(e) => setManualCheckOut(e.target.value)}
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-brand-500 text-right"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-gray-700">الحالة</label>
                <select
                  value={manualStatus}
                  onChange={(e) => setManualStatus(e.target.value as AttendanceStatus)}
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-brand-500 text-right"
                >
                  <option value="present">حاضر (Present)</option>
                  <option value="temporary_exit">خروج مؤقت (Temporary Exit)</option>
                  <option value="checked_out">تم الانصراف (Checked Out)</option>
                  <option value="absent">غائب (Absent)</option>
                </select>
              </div>

              <div className="p-3 bg-brand-50/60 rounded-xl border border-brand-100 flex items-center justify-between">
                <div>
                  <label htmlFor="allowMinorOvertimeModal" className="font-bold text-gray-800 text-xs block cursor-pointer">
                    احتساب الإضافي لأقل من نصف ساعة
                  </label>
                  <span className="text-[10px] text-gray-500">
                    السماح للموظف باحتساب دقائق الأوفر تايم حتى إن كانت أقل من 30 دقيقة
                  </span>
                </div>
                <input
                  id="allowMinorOvertimeModal"
                  type="checkbox"
                  checked={manualAllowMinorOvertime}
                  onChange={(e) => setManualAllowMinorOvertime(e.target.checked)}
                  className="w-4 h-4 rounded text-brand-900 focus:ring-brand-500 cursor-pointer accent-brand-900"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-gray-700">سبب التعديل اليدوي</label>
                <textarea
                  rows={2}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="اكتب سبب إجراء التعديل اليدوي للتوثيق..."
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-brand-500 text-right"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 px-6 py-4 bg-gray-50 border-t border-brand-100">
              <button
                type="button"
                onClick={() => setEditingRecord(null)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl font-bold text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleSaveManualEdit}
                className="px-5 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-bold text-xs transition-all cursor-pointer shadow-md"
              >
                حفظ التعديلات
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        title="تأكيد حذف سجل الحضور"
        description={`هل أنت متأكد من حذف سجل دوام "${deleteTarget?.employeeName ?? ''}" لهذا اليوم؟`}
        confirmText="حذف السجل"
        cancelText="إلغاء"
        variant="danger"
        onConfirm={confirmDeleteAttendance}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};
export default Attendance;
