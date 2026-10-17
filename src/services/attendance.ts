import type {
  AttendanceDocument,
  AttendanceShiftSettings,
  AttendanceStatus,
  EmployeeDocument,
  GeneralSettingsDocument,
  ShiftType,
  TemporaryExitRecord,
} from '../types';

export const DEFAULT_SHIFT_MORNING: AttendanceShiftSettings = {
  shiftType: 'morning',
  workStartTime: '09:00',
  workEndTime: '18:00',
  gracePeriodMinutes: 0,
  lateRule: { afterMinutes: 0 },
  absenceRule: { afterMinutes: 480 },
};

export const DEFAULT_SHIFT_EVENING: AttendanceShiftSettings = {
  shiftType: 'evening',
  workStartTime: '12:00',
  workEndTime: '20:00',
  gracePeriodMinutes: 0,
  lateRule: { afterMinutes: 0 },
  absenceRule: { afterMinutes: 480 },
};

export const DEFAULT_ATTENDANCE_SETTINGS: Pick<
  GeneralSettingsDocument,
  'workStartTime' | 'workEndTime' | 'shiftType' | 'gracePeriodMinutes' | 'lateRule' | 'absenceRule' | 'shifts'
> = {
  workStartTime: DEFAULT_SHIFT_MORNING.workStartTime,
  workEndTime: DEFAULT_SHIFT_MORNING.workEndTime,
  shiftType: DEFAULT_SHIFT_MORNING.shiftType,
  gracePeriodMinutes: 0,
  lateRule: { afterMinutes: 0 },
  absenceRule: { afterMinutes: 480 },
  shifts: {
    morning: DEFAULT_SHIFT_MORNING,
    evening: DEFAULT_SHIFT_EVENING,
  },
};

/**
 * استخراج إعدادات ومواعيد الوردية من إعدادات النظام العامة مباشرة
 * يتم اعتماد مواعيد الشفت الصباحي والمسائي المحددة في الإعدادات العامة لجميع الشاشات
 */
export const getShiftSettings = (
  settings: GeneralSettingsDocument,
  employee?: EmployeeDocument,
  overrideShift?: ShiftType
): AttendanceShiftSettings => {
  const shiftType: ShiftType = overrideShift ?? employee?.shiftType ?? settings.shiftType ?? 'morning';
  const defaultBase = shiftType === 'evening' ? DEFAULT_SHIFT_EVENING : DEFAULT_SHIFT_MORNING;
  const configuredShift = settings.shifts?.[shiftType] ?? defaultBase;

  return {
    ...configuredShift,
    shiftType,
    workStartTime: configuredShift.workStartTime || (shiftType === 'evening' ? '12:00' : '09:00'),
    workEndTime: configuredShift.workEndTime || (shiftType === 'evening' ? '20:00' : '18:00'),
    gracePeriodMinutes: 30, // فترة السماح الافتراضية نصف ساعة
    lateRule: { afterMinutes: 30 },
    absenceRule: configuredShift.absenceRule || { afterMinutes: 480 },
  };
};

/**
 * لا يوجد حساب تأخير أو إضافي أو خصم
 * النظام يسجل الحضور كـ حاضر بمجرد الدخول
 */
export const calculateAttendanceStatus = (
  log: Pick<AttendanceDocument, 'status'>,
  _settings?: AttendanceShiftSettings
): AttendanceStatus => {
  if (log.status === 'absent') return 'absent';
  if (log.status === 'temporary_exit') return 'temporary_exit';
  if (log.status === 'checked_out') return 'checked_out';
  return 'present';
};

/**
 * حساب ساعات العمل الفعلية المسجلة فقط كبيانات (مع استبعاد فترات الخروج المؤقت)
 */
export const calculateWorkingHours = (
  checkIn?: string,
  checkOut?: string,
  temporaryExits?: TemporaryExitRecord[]
): number => {
  if (!checkIn) return 0;
  const endMs = checkOut ? new Date(checkOut).getTime() : Date.now();
  const startMs = new Date(checkIn).getTime();
  let durationMs = Math.max(0, endMs - startMs);

  // استبعاد فترات الخروج المؤقت
  if (temporaryExits && temporaryExits.length > 0) {
    for (const exit of temporaryExits) {
      if (exit.exitTime) {
        const exitMs = new Date(exit.exitTime).getTime();
        const returnMs = exit.returnTime ? new Date(exit.returnTime).getTime() : endMs;
        const outDuration = Math.max(0, returnMs - exitMs);
        durationMs = Math.max(0, durationMs - outDuration);
      }
    }
  }

  return Math.round((durationMs / (1000 * 60 * 60)) * 10) / 10;
};

/**
 * حساب التأخير والإضافي وفق سياسة النظام:
 * 1. الحضور متأخراً: بعد نصف ساعة (30 دقيقة) يتم الخصم بسعر الساعة الأساسية
 * 2. الأوفر تايم: بعد نصف ساعة يتم حساب الوقت * 1.5 ساعة، مع إمكانية السماح لبعض الموظفين باحتساب الإضافي لأقل من نصف ساعة
 */
export interface AttendanceCalculationResult {
  workingHours: number;
  lateMinutes: number;
  lateDeductionHours: number;
  overtimeMinutes: number;
  overtimeHours: number;
}

export const calculateAttendanceMetrics = (params: {
  date: string; // YYYY-MM-DD
  checkIn?: string; // ISO
  checkOut?: string; // ISO
  scheduledStartTime?: string; // "09:00"
  scheduledEndTime?: string; // "18:00"
  temporaryExits?: TemporaryExitRecord[];
  allowMinorOvertime?: boolean;
}): AttendanceCalculationResult => {
  const {
    date,
    checkIn,
    checkOut,
    scheduledStartTime,
    scheduledEndTime,
    temporaryExits,
    allowMinorOvertime = false,
  } = params;

  const workingHours = calculateWorkingHours(checkIn, checkOut, temporaryExits);

  if (!checkIn || !scheduledStartTime) {
    return {
      workingHours,
      lateMinutes: 0,
      lateDeductionHours: 0,
      overtimeMinutes: 0,
      overtimeHours: 0,
    };
  }

  // حساب وقت البداية المجدول بالمللي ثانية
  const [startH, startM] = scheduledStartTime.split(':').map(Number);
  const [sYear, sMonth, sDay] = date.split('-').map(Number);
  const scheduledStartMs = new Date(sYear, sMonth - 1, sDay, startH, startM, 0, 0).getTime();
  const actualCheckInMs = new Date(checkIn).getTime();

  // دقائق التأخير
  let lateMinutes = 0;
  let lateDeductionHours = 0;
  if (actualCheckInMs > scheduledStartMs) {
    const diffMs = actualCheckInMs - scheduledStartMs;
    lateMinutes = Math.floor(diffMs / (1000 * 60));

    // إذا تجاوز التأخير نصف ساعة (30 دقيقة)، يتم الخصم بسعر الساعة
    if (lateMinutes > 30) {
      // احتساب الساعات بدقة (مثلاً 45 دقيقة = 0.75 ساعة أو تقريب عشري)
      lateDeductionHours = Math.round((lateMinutes / 60) * 100) / 100;
    }
  }

  // حساب الأوفر تايم (فقط في حال تم تسجيل الانصراف)
  let overtimeMinutes = 0;
  let overtimeHours = 0;

  if (checkOut && scheduledEndTime) {
    const [endH, endM] = scheduledEndTime.split(':').map(Number);
    const scheduledEndMs = new Date(sYear, sMonth - 1, sDay, endH, endM, 0, 0).getTime();
    const actualCheckOutMs = new Date(checkOut).getTime();

    if (actualCheckOutMs > scheduledEndMs) {
      const overMs = actualCheckOutMs - scheduledEndMs;
      overtimeMinutes = Math.floor(overMs / (1000 * 60));

      // الشرط: إما الموظف مسموح له بالأوفر تايم لأقل من نصف ساعة، أو تجاوز 30 دقيقة
      if (allowMinorOvertime || overtimeMinutes > 30) {
        // حساب الوقت * 1.5 ساعة
        const baseOvertimeHours = overtimeMinutes / 60;
        overtimeHours = Math.round(baseOvertimeHours * 1.5 * 100) / 100;
      }
    }
  }

  return {
    workingHours,
    lateMinutes,
    lateDeductionHours,
    overtimeMinutes,
    overtimeHours,
  };
};

