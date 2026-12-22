import React, { useState, useEffect, useRef } from 'react';
import { dbService } from '../../services/db';
import { useSettings } from '../../context/SettingsContext';
import type { EmployeeDocument, SalaryCycleDocument, SalaryRecordDocument, OvertimeDocument, AttendanceDocument } from '../../types';
import { useReactToPrint } from 'react-to-print';
import { formatCurrency } from '../../utils/currency';
import { formatHours, roundHours } from '../../utils/number';
import { ConfirmModal } from '../../components/ui/ConfirmModal';
import {
  Wallet, Plus, CheckCircle, Printer, Calendar,
  Edit3, X, FileText, Gift, Building, Trash2,
  RefreshCw, AlertCircle
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { calculateAttendanceMetrics } from '../../services/attendance';

export const Salaries: React.FC = () => {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('salary.create');
  const canEdit = hasPermission('salary.edit');
  const canDelete = hasPermission('salary.delete');
  const canApprove = hasPermission('salary.approve');
  const canPay = hasPermission('salary.pay');

  const [cycles, setCycles] = useState<SalaryCycleDocument[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<string>('');
  const [records, setRecords] = useState<SalaryRecordDocument[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceDocument[]>([]);
  const [employees, setEmployees] = useState<EmployeeDocument[]>([]);
  const [overtimes, setOvertimes] = useState<OvertimeDocument[]>([]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [editingRecord, setEditingRecord] = useState<SalaryRecordDocument | null>(null);
  const [viewingPayslip, setViewingPayslip] = useState<SalaryRecordDocument | null>(null);
  const [generateConfirm, setGenerateConfirm] = useState<{ month: number; year: number; cycleId: string; isReplacement?: boolean } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SalaryRecordDocument | null>(null);
  const [paidConfirmOpen, setPaidConfirmOpen] = useState(false);
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [deleteCycleConfirm, setDeleteCycleConfirm] = useState(false);

  const { settings } = useSettings();
  const currencySymbol = settings?.globalCurrency ?? settings?.currency ?? '₪';

  const recalculateAttendanceRecord = (attendance: AttendanceDocument): AttendanceDocument => {
    if (!attendance.checkIn || !attendance.checkOut) return attendance;
    const metrics = calculateAttendanceMetrics({
      date: attendance.date,
      checkIn: attendance.checkIn,
      checkOut: attendance.checkOut,
      scheduledStartTime: attendance.scheduledStartTime,
      scheduledEndTime: attendance.scheduledEndTime,
      temporaryExits: attendance.temporaryExits,
      allowMinorOvertime: attendance.allowMinorOvertime,
      dailyWorkingHours: settings?.dailyWorkingHours || 8,
    });
    return { ...attendance, ...metrics };
  };

  // Compatibility fallback for old attendance rows that contain workingHours
  // but were saved before overtimeMinutes/overtimeHours were persisted.
  const getEffectiveOvertimeHours = (attendance: AttendanceDocument): number => {
    const recalculated = recalculateAttendanceRecord(attendance);
    if ((recalculated.overtimeHours || 0) > 0) return recalculated.overtimeHours || 0;
    const dailyHours = settings?.dailyWorkingHours || 8;
    const overtimeMinutes = Math.max(0, Math.floor(((recalculated.workingHours || 0) - dailyHours) * 60));
    return overtimeMinutes >= 30
      ? Math.round((overtimeMinutes / 60) * 1.5 * 100) / 100
      : 0;
  };

  // Edit Form States
  const [adjustmentCategory, setAdjustmentCategory] = useState<'BONUS' | 'DEDUCTION'>('BONUS');
  const [adjustmentAmount, setAdjustmentAmount] = useState<string>('');
  const [adjustmentReason, setAdjustmentReason] = useState<string>('');

  // Print Ref
  const printComponentRef = useRef<HTMLDivElement>(null);

  // Build display details from attendance as a compatibility layer for salary
  // records created before attendance-day and lateness fields were persisted.
  const getAttendanceDetails = (record: SalaryRecordDocument, sourceLogs = attendanceLogs): SalaryRecordDocument => {
    const logs = sourceLogs.filter(
      (a) => a.employeeId === record.employeeId && a.date.startsWith(record.cycleId)
    ).map(recalculateAttendanceRecord);
    if (logs.length === 0) return record;

    const dailyHours = settings?.dailyWorkingHours || 8;
    const presentDays = logs.filter((a) => a.status !== 'absent').length;
    const absentDays = logs.filter((a) => a.status === 'absent').length;
    const lateMinutes = logs.reduce((sum, a) => sum + (a.lateMinutes || 0), 0);
    const lateHoursRaw = logs.reduce(
      (sum, a) => sum + (a.lateDeductionHours || ((a.lateMinutes || 0) > 30 ? (a.lateMinutes || 0) / 60 : 0)),
      0
    );
    const lateHours = Math.round(lateHoursRaw * 100) / 100;
    const absenceDeduction = Math.round((record.basicSalary / 26) * absentDays);
    const lateDeduction = Math.round(lateHoursRaw * (record.basicSalary / 26 / dailyHours));
    const attendanceOvertimeHours = logs.reduce((sum, a) => sum + getEffectiveOvertimeHours(a), 0);
    const attendanceHourlyRate = (record.basicSalary / 26) / dailyHours;
    const calculatedOvertimeAmount = settings?.overtimeRateType === 'fixed'
      ? Math.round(attendanceOvertimeHours * (settings.fixedOvertimeRate || 25))
      : Math.round(attendanceOvertimeHours * attendanceHourlyRate);
    const missingOvertimeAmount = Math.max(0, calculatedOvertimeAmount - (record.overtimeAmount || 0));
    const displayedAbsenceDeduction = Math.max(record.absenceDeduction ?? 0, absenceDeduction);
    const displayedLateDeduction = Math.max(record.lateDeduction ?? 0, lateDeduction);
    const calculatedSystemDeductions = displayedAbsenceDeduction + displayedLateDeduction;
    // Older salary snapshots may contain only the absence deduction. Add the
    // missing lateness amount to the displayed total and net without waiting
    // for a destructive delete/recreate operation.
    const missingDeduction = Math.max(0, calculatedSystemDeductions - (record.deductions || 0));

    return {
      ...record,
      presentDays,
      absentDays,
      lateMinutes,
      lateHours,
      absenceDeduction: displayedAbsenceDeduction,
      lateDeduction: displayedLateDeduction,
      deductions: (record.deductions || 0) + missingDeduction,
      overtimeHours: roundHours(Math.max(record.overtimeHours || 0, attendanceOvertimeHours)),
      overtimeAmount: Math.max(record.overtimeAmount || 0, calculatedOvertimeAmount),
      netSalary: (record.netSalary || 0) - missingDeduction + missingOvertimeAmount,
    };
  };

  const fetchBaseData = async () => {
    try {
      const cycs = await dbService.getSalaryCycles();
      const emps = await dbService.getEmployees(true);
      const ovs = await dbService.getOvertimeRecords();

      setCycles(cycs);
      setEmployees(emps);
      setOvertimes(ovs);

      if (cycs.length > 0 && !selectedCycleId) {
        setSelectedCycleId(cycs[0].id);
      }
    } catch (error) {
      console.error(error);
    }
  };

  const fetchRecords = async () => {
    if (!selectedCycleId) return;
    try {
      const recs = await dbService.getSalaryRecords(selectedCycleId);
      const [atts, emps] = await Promise.all([
        dbService.getAttendance(),
        dbService.getEmployees(true),
      ]);
      setAttendanceLogs(atts);
      setRecords(recs.map((record) => getAttendanceDetails(record, atts)));
      setEmployees(emps);
    } catch (error) {
      console.error(error);
    }
  };

  useEffect(() => {
    fetchBaseData();
  }, []);

  useEffect(() => {
    fetchRecords();
  }, [selectedCycleId]);

  // Recalculate currently selected draft cycle
  const requestRecalculateSelectedCycle = () => {
    if (!selectedCycleId) return;
    const current = cycles.find(c => c.id === selectedCycleId);
    if (!current) return;
    if (current.status !== 'draft') {
      alert("⚠️ لا يمكن إعادة احتساب كشف تم اعتماده أو قفله.");
      return;
    }
    setGenerateConfirm({ month: current.month, year: current.year, cycleId: current.id, isReplacement: true });
  };

  // Generate new Salary Cycle
  const requestGenerateCycle = () => {
    const month = new Date().getMonth() + 1; // 1-indexed
    const year = new Date().getFullYear();
    const cycleId = `${year}-${String(month).padStart(2, '0')}`;

    const existingCycle = cycles.find(c => c.id === cycleId);
    if (existingCycle) {
      if (existingCycle.status === 'approved' || existingCycle.status === 'paid' || existingCycle.status === 'closed') {
        alert("⚠️ لا يمكن إعادة توليد الكشف لأن كشف هذا الشهر تم اعتماده أو قفله.");
        return;
      } else {
        // It's a draft, prompt to replace
        setGenerateConfirm({ month, year, cycleId, isReplacement: true });
        return;
      }
    }

    setGenerateConfirm({ month, year, cycleId, isReplacement: false });
  };

  const handleGenerateCycle = async () => {
    if (!generateConfirm) return;
    const { month, year, cycleId } = generateConfirm;
    setIsProcessing(true);
    try {
      // 1. Fetch latest fresh employee profiles and overtime from DB to ensure new basic salaries are captured
      const freshEmployees = await dbService.getEmployees(true);
      const freshOvertimes = await dbService.getOvertimeRecords();
      setEmployees(freshEmployees);
      setOvertimes(freshOvertimes);

      // Create Cycle Doc
      const newCycle: SalaryCycleDocument = {
        id: cycleId,
        month,
        year,
        status: 'draft',
        processedBy: "المحاسب المالي",
        processedAt: new Date().toISOString()
      };

      // Fetch transaction types to find 'حسم غياب'
      const fTypes = await dbService.getFinancialTransactionTypes();
      const absenceType = fTypes.find(t => t.name === 'حسم غياب');

      // Fetch all financial transactions for this cycle
      const cycleTransactions = await dbService.getFinancialTransactions(cycleId);

      // If replacement, delete old system-generated ones
      if (generateConfirm.isReplacement) {
        for (const t of cycleTransactions) {
          if (t.source === 'system') {
            await dbService.deleteFinancialTransaction(t.id);
          }
        }
      }

      // 2. Generate Records for all active employees using fresh profiles
      const activeEmps = freshEmployees.filter(e => e.status === 'active');
      const salaryRecords: SalaryRecordDocument[] = [];

      // Also get attendance array to reduce queries. Before calculating pay,
      // materialize missing attendance as explicit absence for past operational
      // dates. This repairs historical days where the quick-attendance flow
      // only showed "not attended" without persisting an absent record.
      let monthlyAttendance = (await dbService.getAttendance()).map(recalculateAttendanceRecord);
      const today = new Date().toISOString().split('T')[0];
      const monthAttendance = monthlyAttendance.filter(a => a.date.startsWith(cycleId));
      const operationalPastDates = Array.from(new Set(
        monthAttendance
          .filter(a => a.date < today)
          .map(a => a.date)
      ));

      const missingAbsenceRecords: AttendanceDocument[] = [];
      for (const date of operationalPastDates) {
        const recordedEmployeeIds = new Set(
          monthAttendance.filter(a => a.date === date).map(a => a.employeeId)
        );

        for (const emp of activeEmps) {
          // Do not create an absence before the employee's hire date.
          if (emp.hireDate && emp.hireDate > date) continue;
          if (recordedEmployeeIds.has(emp.id)) continue;

          const shiftType = emp.shiftType || settings?.shiftType || 'morning';
          const shift = settings?.shifts?.[shiftType];
          const absentRecord: AttendanceDocument = {
            id: `${emp.id}_${date}`,
            employeeId: emp.id,
            employeeName: emp.fullName,
            date,
            workingHours: 0,
            status: 'absent',
            shiftType,
            scheduledStartTime: shift?.workStartTime || settings?.workStartTime || '09:00',
            scheduledEndTime: shift?.workEndTime || settings?.workEndTime || '18:00',
            temporaryExits: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            auditTrail: [{
              id: `audit_${Date.now()}_${emp.id}_${date}`,
              action: 'mark_absent',
              changedBy: 'system',
              changedAt: new Date().toISOString(),
              after: { status: 'absent', date },
              reason: 'تم إنشاء الغياب تلقائياً أثناء توليد كشف الرواتب لعدم وجود سجل حضور',
            }],
          };

          await dbService.recordAttendance(absentRecord);
          missingAbsenceRecords.push(absentRecord);
        }
      }
      monthlyAttendance = [...monthlyAttendance, ...missingAbsenceRecords];

      for (const emp of activeEmps) {
        // Calculate hourly rate for this employee
        const dailyHours = settings?.dailyWorkingHours || 8;
        const hourlyRate = (emp.basicSalary / 26) / dailyHours;

        // 1. Calculate overtime from attendance records for this month
        const empMonthAttendance = monthlyAttendance.filter(
          a => a.employeeId === emp.id && a.date.startsWith(cycleId)
        );

        const attendanceOvertimeHours = empMonthAttendance.reduce(
          (sum, a) => sum + getEffectiveOvertimeHours(a), 0
        );

        // Overtime from dedicated overtime entries
        const empOvs = (freshOvertimes || overtimes).filter(o => o.employeeId === emp.id && o.date.startsWith(cycleId));
        const manualOvsHours = empOvs.reduce((sum, o) => sum + o.hours, 0);
        const manualOvsAmount = empOvs.reduce((sum, o) => sum + o.totalAmount, 0);

        // Calculate attendance overtime amount based on settings
        let attendanceOvertimeAmount = 0;
        if (settings?.overtimeRateType === 'fixed') {
          attendanceOvertimeAmount = Math.round(attendanceOvertimeHours * (settings.fixedOvertimeRate || 25));
        } else {
          // Attendance overtimeHours already incorporates the 1.5x factor from calculateAttendanceMetrics
          attendanceOvertimeAmount = Math.round(attendanceOvertimeHours * hourlyRate);
        }

        const totalOvsHours = roundHours(manualOvsHours + attendanceOvertimeHours);
        const totalOvsAmount = manualOvsAmount + attendanceOvertimeAmount;

        // 2. Calculate late deduction from attendance records
        // For late > 30 mins: lateDeductionHours was computed
        const totalLateMinutes = empMonthAttendance.reduce(
          (sum, a) => sum + (a.lateMinutes || 0), 0
        );
        // Rebuild the deductible hours from late minutes as a compatibility
        // fallback for attendance records created before lateDeductionHours
        // was persisted correctly.
        const totalLateHours = empMonthAttendance.reduce(
          (sum, a) => sum + (a.lateDeductionHours || ((a.lateMinutes || 0) > 30 ? (a.lateMinutes || 0) / 60 : 0)), 0
        );
        const lateDeductionAmount = Math.round(totalLateHours * hourlyRate);

        // 3. Fetch absent count from attendance for this month
        const absentCount = empMonthAttendance.filter(a => a.status === 'absent').length;
        const absentDeduction = Math.round((emp.basicSalary / 26) * absentCount);

        const newSysTransactions: import('../../types').EmployeeFinancialTransaction[] = [];

        // Add absence transaction if applicable
        if (absentDeduction > 0 && absenceType) {
          const absenceTrans: import('../../types').EmployeeFinancialTransaction = {
            id: `ft_sys_abs_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            employeeId: emp.id,
            employeeName: emp.fullName,
            typeId: absenceType.id,
            typeName: absenceType.name,
            category: absenceType.category,
            title: `حسم غياب (${absentCount} يوم)`,
            amount: absentDeduction,
            date: new Date().toISOString().split('T')[0],
            monthCycle: cycleId,
            source: 'system',
            status: 'applied',
            addedBy: 'System',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          await dbService.addFinancialTransaction(absenceTrans);
          newSysTransactions.push(absenceTrans);
        }

        // Add late deduction transaction if applicable
        // Keep payroll generation functional even if an older database does
        // not contain the system transaction type yet.
        const lateType = fTypes.find(t => t.name === 'حسم تأخير دوام') ?? {
          id: 'type-8',
          name: 'حسم تأخير دوام',
          category: 'DEDUCTION' as const,
          isSystem: true,
          createdAt: new Date().toISOString(),
        };
        if (lateDeductionAmount > 0) {
          const lateTrans: import('../../types').EmployeeFinancialTransaction = {
            id: `ft_sys_late_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            employeeId: emp.id,
            employeeName: emp.fullName,
            typeId: lateType.id,
            typeName: lateType.name,
            category: lateType.category,
            title: `حسم تأخير دوام (${totalLateMinutes} دقيقة / ${Math.round(totalLateHours * 100) / 100} ساعة)`,
            amount: lateDeductionAmount,
            date: new Date().toISOString().split('T')[0],
            monthCycle: cycleId,
            source: 'system',
            status: 'applied',
            addedBy: 'System',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          await dbService.addFinancialTransaction(lateTrans);
          newSysTransactions.push(lateTrans);
        }

        // Gather all applied/pending transactions for this employee
        let empTransactions = cycleTransactions.filter(t => t.employeeId === emp.id && t.source !== 'system');
        empTransactions = [...empTransactions, ...newSysTransactions];

        // Mark all as applied
        for (const t of empTransactions) {
          if (t.status === 'pending') {
            await dbService.updateFinancialTransaction(t.id, { status: 'applied' });
            t.status = 'applied'; // update locally for snapshot
          }
        }

        const totalBonuses = empTransactions.filter(t => t.category === 'BONUS').reduce((s, t) => s + t.amount, 0);
        const totalDeductions = empTransactions.filter(t => t.category === 'DEDUCTION').reduce((s, t) => s + t.amount, 0);
        const presentDays = empMonthAttendance.filter(a => a.status !== 'absent').length;
        const absentDays = empMonthAttendance.filter(a => a.status === 'absent').length;
        const absenceDeduction = empTransactions
          .filter(t => t.category === 'DEDUCTION' && t.typeName === 'حسم غياب')
          .reduce((s, t) => s + t.amount, 0);
        const lateDeduction = empTransactions
          .filter(t => t.category === 'DEDUCTION' && (t.typeName.includes('تأخير') || t.title.includes('تأخير')))
          .reduce((s, t) => s + t.amount, 0);
        const lateMinutes = empMonthAttendance.reduce((s, a) => s + (a.lateMinutes || 0), 0);
        const lateHours = Math.round((lateMinutes / 60) * 100) / 100;

        const netSal = emp.basicSalary + totalOvsAmount + totalBonuses - totalDeductions;

        salaryRecords.push({
          id: `${cycleId}_${emp.id}`,
          cycleId,
          employeeId: emp.id,
          employeeNo: emp.employeeNo,
          employeeName: emp.fullName,
          jobTitle: emp.jobTitle,
          basicSalary: emp.basicSalary,
          overtimeHours: totalOvsHours,
          overtimeAmount: totalOvsAmount,
          presentDays,
          absentDays,
          absenceDeduction,
          lateDeduction,
          lateMinutes,
          lateHours,
          bonuses: totalBonuses,
          deductions: totalDeductions,
          netSalary: netSal,
          transactions: empTransactions,
          status: 'unpaid',
          advances: 0
        });
      }

      if (generateConfirm.isReplacement) {
        await dbService.deleteSalaryCycle(cycleId);
      }
      await dbService.createSalaryCycle(newCycle, salaryRecords);
      setGenerateConfirm(null);
      await fetchBaseData();
      setSelectedCycleId(cycleId);
    } catch (error) {
      console.error(error);
      alert("حدث خطأ أثناء معالجة كشف الرواتب.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleOpenEditRecord = (rec: SalaryRecordDocument) => {
    setEditingRecord(rec);
    setAdjustmentCategory('BONUS');
    setAdjustmentAmount('');
    setAdjustmentReason('');
  };

  const handleSaveEditedRecord = async () => {
    if (!editingRecord || !adjustmentAmount || Number(adjustmentAmount) <= 0 || !adjustmentReason) {
      alert("الرجاء إدخال مبلغ ومبرر صحيح للتسوية");
      return;
    }

    try {
      const fTypes = await dbService.getFinancialTransactionTypes();
      const adjustType = fTypes.find(t => t.name === (adjustmentCategory === 'BONUS' ? 'تسوية راتب' : 'تسوية راتب (سالب)'));

      if (!adjustType) {
        alert("نوع تسوية الراتب غير متوفر في الإعدادات");
        return;
      }

      const newTrans: import('../../types').EmployeeFinancialTransaction = {
        id: `ft_man_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        employeeId: editingRecord.employeeId,
        employeeName: editingRecord.employeeName,
        typeId: adjustType.id,
        typeName: adjustType.name,
        category: adjustType.category,
        title: adjustmentReason,
        amount: Number(adjustmentAmount),
        date: new Date().toISOString().split('T')[0],
        monthCycle: editingRecord.cycleId,
        source: 'manual',
        status: 'applied',
        addedBy: "تعديل راتب",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      await dbService.addFinancialTransaction(newTrans);

      const newBonuses = editingRecord.bonuses + (adjustmentCategory === 'BONUS' ? Number(adjustmentAmount) : 0);
      const newDeductions = editingRecord.deductions + (adjustmentCategory === 'DEDUCTION' ? Number(adjustmentAmount) : 0);
      const newNetSal = editingRecord.basicSalary + editingRecord.overtimeAmount + newBonuses - newDeductions;

      const updatedTransactions = [...(editingRecord.transactions || []), newTrans];

      await dbService.updateSalaryRecord(editingRecord.id, {
        bonuses: newBonuses,
        deductions: newDeductions,
        netSalary: newNetSal,
        transactions: updatedTransactions
      });

      setEditingRecord(null);
      await fetchRecords();
    } catch (error) {
      alert("حدث خطأ أثناء تحديث بيانات الراتب وتكوين التسوية.");
    }
  };

  const handleDeleteSalaryRecord = async (rec: SalaryRecordDocument) => {
    setDeleteTarget(rec);
  };

  const confirmDeleteSalaryRecord = async () => {
    if (!deleteTarget) return;
    try {
      await dbService.deleteSalaryRecord(deleteTarget.id);
      setDeleteTarget(null);
      await fetchRecords();
    } catch (error) {
      alert("حدث خطأ أثناء حذف سجل الراتب.");
    }
  };

  const handleMarkCyclePaid = async () => {
    if (!selectedCycleId) return;
    setPaidConfirmOpen(true);
  };

  const confirmMarkCyclePaid = async () => {
    if (!selectedCycleId) return;
    try {
      await dbService.updateSalaryCycleStatus(selectedCycleId, 'paid');
      setPaidConfirmOpen(false);
      await fetchBaseData();
      await fetchRecords();
    } catch (error) {
      alert("حدث خطأ أثناء صرف الرواتب.");
    }
  };

  const handleApproveCycle = async () => {
    if (!selectedCycleId) return;
    setApproveConfirmOpen(true);
  };

  const confirmApproveCycle = async () => {
    if (!selectedCycleId) return;
    try {
      await dbService.updateSalaryCycleStatus(selectedCycleId, 'approved');
      setApproveConfirmOpen(false);
      await fetchBaseData();
      await fetchRecords();
    } catch (error) {
      alert("حدث خطأ أثناء اعتماد الرواتب.");
    }
  };

  const confirmDeleteCycle = async () => {
    if (!selectedCycleId) return;
    try {
      await dbService.deleteSalaryCycle(selectedCycleId);
      setDeleteCycleConfirm(false);
      await fetchBaseData();
      setSelectedCycleId(cycles.length > 1 ? cycles.find(c => c.id !== selectedCycleId)?.id || '' : '');
    } catch (error: any) {
      alert(error.message || "حدث خطأ أثناء حذف الكشف.");
    }
  };

  const handlePrint = useReactToPrint({
    contentRef: printComponentRef,
    documentTitle: viewingPayslip ? `كشف_راتب_${viewingPayslip.employeeName}` : 'كشف_رواتب',
  });

  const activeCycle = cycles.find(c => c.id === selectedCycleId);

  // Check if any employee's current basicSalary in their master profile differs from this draft's records
  const salaryMismatches = React.useMemo(() => {
    if (!activeCycle || activeCycle.status !== 'draft' || records.length === 0) return [];
    return records
      .map(rec => {
        const emp = employees.find(e => e.id === rec.employeeId);
        if (emp && emp.basicSalary !== rec.basicSalary) {
          return {
            employeeId: emp.id,
            employeeName: emp.fullName,
            oldSalary: rec.basicSalary,
            newSalary: emp.basicSalary,
            diff: emp.basicSalary - rec.basicSalary,
          };
        }
        return null;
      })
      .filter(Boolean) as Array<{
        employeeId: string;
        employeeName: string;
        oldSalary: number;
        newSalary: number;
        diff: number;
      }>;
  }, [activeCycle, records, employees]);

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">إداري ومحاسب كشوفات الرواتب</h1>
          <p className="text-xs text-gray-400 mt-1">توليد الكشف الشهري التلقائي، مراجعة المستحقات، ورفع الكشوفات للطباعة الرسمية.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* Select active cycle */}
          {cycles.length > 0 && (
            <div className="relative">
              <span className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 pointer-events-none">
                <Calendar size={16} />
              </span>
              <select
                className="py-2.5 pr-10 pl-4 bg-white border border-gray-200 rounded-xl text-xs font-bold text-gray-700 focus:outline-hidden focus:ring-2 focus:ring-brand-500 cursor-pointer appearance-none"
                value={selectedCycleId}
                onChange={(e) => setSelectedCycleId(e.target.value)}
              >
                {cycles.map(c => (
                  <option key={c.id} value={c.id}>كشف رواتب شهر {c.id}</option>
                ))}
              </select>
            </div>
          )}

          {canCreate && (
            <button
              onClick={requestGenerateCycle}
              disabled={isProcessing}
              className="px-5 py-2.5 bg-gradient-to-l from-brand-700 to-brand-600 hover:from-brand-800 hover:to-brand-700 text-white rounded-xl font-bold text-xs shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Plus size={16} />
              <span>{isProcessing ? 'جاري المعالجة...' : 'توليد كشف الشهر الحالي'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Salary List & Audit Section */}
      {selectedCycleId ? (
        <div className="space-y-4 animate-fade-in">
          {/* Cycle State Header */}
          <div className="bg-white p-5 rounded-2xl border border-brand-100 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="text-[10px] text-gray-400 font-bold block">حالة دورة الرواتب النشطة</span>
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-sm text-gray-800">كشف رواتب ({selectedCycleId})</span>
                {activeCycle?.status === 'paid' ? (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-green-50 text-green-700 border border-green-200">
                    مدفوع ومقفل (Locked)
                  </span>
                ) : activeCycle?.status === 'approved' ? (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                    معتمد (Approved)
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 animate-pulse">
                    مسودة قيد المراجعة (Draft)
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeCycle?.status === 'draft' && (
                <>
                  {canCreate && (
                    <button
                      onClick={requestRecalculateSelectedCycle}
                      disabled={isProcessing}
                      className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-60"
                      title="إعادة احتساب الكشف لتحديث الرواتب الأساسية ومؤشرات الحضور"
                    >
                      <RefreshCw size={15} className={isProcessing ? "animate-spin" : ""} />
                      <span>تحديث واحتساب المسودة</span>
                    </button>
                  )}
                  {canDelete && (
                    <button
                      onClick={() => setDeleteCycleConfirm(true)}
                      className="px-4 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                    >
                      <Trash2 size={16} />
                      <span>حذف الكشف</span>
                    </button>
                  )}
                  {canApprove && (
                    <button
                      onClick={handleApproveCycle}
                      className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
                    >
                      <CheckCircle size={16} />
                      <span>اعتماد الكشف</span>
                    </button>
                  )}
                </>
              )}
              {activeCycle?.status === 'approved' && canPay && (
                <button
                  onClick={handleMarkCyclePaid}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
                >
                  <CheckCircle size={16} />
                  <span>تسجيل كمدفوع (قفل نهائي)</span>
                </button>
              )}
            </div>
          </div>

          {/* Salary Discrepancy Alert Banner */}
          {salaryMismatches.length > 0 && (
            <div className="bg-gradient-to-l from-amber-50 to-orange-50 border border-amber-300 rounded-2xl p-4 text-amber-900 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-xs animate-fade-in">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-amber-100 rounded-xl text-amber-700 mt-0.5 shrink-0">
                  <AlertCircle size={20} />
                </div>
                <div>
                  <h4 className="font-bold text-xs md:text-sm text-amber-900 flex items-center gap-2">
                    <span>تنبيه تدقيق محاسبي: رصد تعديل في الراتب الأساسي</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-200 text-amber-800 font-extrabold">
                      {salaryMismatches.length} {salaryMismatches.length === 1 ? 'موظف' : 'موظفين'}
                    </span>
                  </h4>
                  <p className="text-[11px] text-amber-800 mt-1 leading-relaxed">
                    تم تعديل الراتب الأساسي لبعض الموظفين في ملفاتهم الشخصية، بينما هذه المسودة ما زالت محتفظة بالراتب المحسوب وقت التوليد الأول:
                  </p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {salaryMismatches.map(m => (
                      <span key={m.employeeId} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 border border-amber-200 text-[10px] font-semibold text-gray-800 shadow-2xs">
                        <span className="font-bold">{m.employeeName}:</span>
                        <span className="text-gray-400 line-through">{formatCurrency(m.oldSalary, currencySymbol)}</span>
                        <span className="text-emerald-700 font-bold">⬅ {formatCurrency(m.newSalary, currencySymbol)}</span>
                        <span className="text-xs text-brand-700 font-bold">({m.diff > 0 ? `+${m.diff}` : m.diff})</span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
              {canCreate && (
                <button
                  onClick={requestRecalculateSelectedCycle}
                  disabled={isProcessing}
                  className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white rounded-xl font-bold text-xs shadow-md transition-all flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw size={15} className={isProcessing ? "animate-spin" : ""} />
                  <span>تحديث ومزامنة المسودة الآن</span>
                </button>
              )}
            </div>
          )}

          {/* Records Table */}
          <div className="bg-white rounded-3xl border border-brand-100 shadow-xs overflow-hidden">
            {records.length === 0 ? (
              <div className="p-16 text-center space-y-3">
                <Wallet size={48} className="mx-auto text-gray-300 animate-pulse" />
                <h3 className="font-bold text-gray-700 text-sm">كشف فارغ</h3>
                <p className="text-xs text-gray-400">لا توجد سجلات رواتب مضافة في مسار هذا الشهر بعد.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="bg-brand-50/50 border-b border-brand-100 text-xs font-bold text-gray-500">
                      <th className="p-4.5 w-14 text-center">#</th>
                      <th className="p-4.5">الموظف</th>
                      <th className="p-4.5">أيام الحضور / الغياب</th>
                      <th className="p-4.5">الراتب الأساسي</th>
                      <th className="p-4.5">الدوام الإضافي (ساعات/قيمة)</th>
                      <th className="p-4.5">المكافآت</th>
                      <th className="p-4.5">الخصومات (غياب/خصم)</th>
                      <th className="p-4.5">صافي الراتب المستحق</th>
                      <th className="p-4.5 text-center">الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-brand-50 text-xs">
                    {records.map((rec, index) => (
                      <tr key={rec.id} className="hover:bg-brand-50/20 transition-all">
                        <td className="p-4.5 text-center font-black text-brand-400">{index + 1}</td>
                        <td className="p-4.5 font-bold text-gray-800">
                          <div>
                            <span className="block">{rec.employeeName}</span>
                            <span className="text-[10px] text-gray-400 font-medium">{rec.jobTitle} ({rec.employeeNo})</span>
                          </div>
                        </td>
                        <td className="p-4.5">
                          <span className="block font-bold text-emerald-700">حضور: {rec.presentDays ?? 0} يوم</span>
                          <span className="block text-red-600 text-[10px] mt-1">غياب: {rec.absentDays ?? 0} يوم</span>
                          {(rec.lateMinutes ?? 0) > 0 && <span className="block text-orange-600 text-[10px] mt-1">تأخير: {rec.lateMinutes} دقيقة</span>}
                        </td>
                        <td className="p-4.5 font-semibold text-gray-700">
                          <span>{formatCurrency(rec.basicSalary, currencySymbol)}</span>
                          {(() => {
                            const empMaster = employees.find(e => e.id === rec.employeeId);
                            if (empMaster && empMaster.basicSalary !== rec.basicSalary && activeCycle?.status === 'draft') {
                              return (
                                <span className="block text-[10px] text-amber-600 font-bold mt-0.5" title="الراتب في ملف الموظف الحالي تم تعديله">
                                  الملف: {formatCurrency(empMaster.basicSalary, currencySymbol)}
                                </span>
                              );
                            }
                            return null;
                          })()}
                        </td>
                        <td className="p-4.5">
                          <span className="font-bold text-brand-900 block">{formatHours(rec.overtimeHours)} ساعة</span>
                          <span className="text-[10px] text-emerald-600 block mt-0.5">+{formatCurrency(rec.overtimeAmount, currencySymbol)}</span>
                        </td>
                        <td className="p-4.5 font-bold text-green-700">+{formatCurrency(rec.bonuses, currencySymbol)}</td>
                        <td className="p-4.5 font-bold text-red-600">
                          <span className="block">-{formatCurrency(rec.deductions, currencySymbol)}</span>
                          <span className="block text-[10px] font-semibold text-red-500 mt-1">غياب: {formatCurrency(rec.absenceDeduction ?? 0, currencySymbol)}</span>
                          {(rec.lateMinutes ?? 0) > 0 && <span className="block text-[10px] font-semibold text-orange-600 mt-0.5">تأخير: {rec.lateMinutes} د ({rec.lateHours} س) / {formatCurrency(rec.lateDeduction ?? 0, currencySymbol)}</span>}
                        </td>
                        <td className="p-4.5 font-black text-sm text-brand-950 bg-brand-50/10">
                          {formatCurrency(rec.netSalary, currencySymbol)}
                        </td>
                        <td className="p-4.5">
                          <div className="flex items-center justify-center gap-2">
                            {activeCycle?.status === 'draft' && (
                              <>
                                {canEdit && (
                                  <button
                                    onClick={() => handleOpenEditRecord(rec)}
                                    className="p-2 bg-brand-50 hover:bg-brand-100 text-brand-700 rounded-lg border border-brand-100 cursor-pointer"
                                    title="إضافة تسوية مالية للراتب"
                                  >
                                    <Edit3 size={13} />
                                  </button>
                                )}
                                {canDelete && (
                                  <button
                                    onClick={() => handleDeleteSalaryRecord(rec)}
                                    className="p-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg border border-red-100 cursor-pointer"
                                    title="حذف سجل الراتب"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </>
                            )}
                            <button
                              onClick={() => setViewingPayslip(rec)}
                              className="p-2 bg-gold-50 hover:bg-gold-100 text-gold-700 rounded-lg border border-gold-200 cursor-pointer"
                              title="كشف الراتب الفردي A4"
                            >
                              <FileText size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white p-16 rounded-3xl border border-brand-100 shadow-xs text-center space-y-4">
          <Wallet size={56} className="mx-auto text-brand-300 animate-bounce" />
          <div className="space-y-1.5">
            <h3 className="font-bold text-gray-700 text-sm">لم يتم إنشاء أي دورة رواتب بعد</h3>
            <p className="text-xs text-gray-400 max-w-sm mx-auto">توليد الكشف الشهري يجمع بيانات موظفي المحل وحضورهم والعمل الإضافي دفعة واحدة وبدقة محاسبية مطلقة.</p>
          </div>
          <button
            onClick={requestGenerateCycle}
            className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-bold text-xs transition-all shadow-md cursor-pointer"
          >
            توليد كشف رواتب فوراً
          </button>
        </div>
      )}

      {/* Popup 1: Edit Record (Bonuses & Deductions) */}
      {editingRecord && (
        <div className="fixed inset-0 bg-brand-950/45 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-brand-100 overflow-hidden animate-scale-in max-h-[90svh] flex flex-col">
            <div className="px-6 py-4 border-b border-brand-100 flex items-center justify-between bg-brand-50/50">
              <h2 className="font-bold text-gray-800 text-base">تسوية راتب: {editingRecord.employeeName}</h2>
              <button onClick={() => setEditingRecord(null)} className="p-1 text-gray-400 hover:text-gray-600 cursor-pointer">
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500">الراتب الأساسي</label>
                  <p className="text-sm font-bold text-gray-800">{formatCurrency(editingRecord.basicSalary, currencySymbol)}</p>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500">قيمة الإضافي المستحقة</label>
                  <p className="text-sm font-bold text-emerald-600">+{formatCurrency(editingRecord.overtimeAmount, currencySymbol)}</p>
                </div>
              </div>

              {/* Edit Bonuses */}
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-600">نوع التسوية</label>
                <select
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs outline-none"
                  value={adjustmentCategory}
                  onChange={(e) => setAdjustmentCategory(e.target.value as 'BONUS' | 'DEDUCTION')}
                >
                  <option value="BONUS">مكافأة أو زيادة في الراتب</option>
                  <option value="DEDUCTION">خصم أو استقطاع</option>
                </select>
              </div>

              {/* Edit Deductions */}
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-600">قيمة التسوية ({currencySymbol})</label>
                <input
                  type="number"
                  placeholder="0"
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs text-right outline-none"
                  value={adjustmentAmount}
                  onChange={(e) => setAdjustmentAmount(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-600">مبرر التسوية المباشرة</label>
                <input
                  type="text"
                  placeholder="مثال: تسوية رصيد سابق"
                  className="w-full py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-xs text-right outline-none"
                  value={adjustmentReason}
                  onChange={(e) => setAdjustmentReason(e.target.value)}
                />
              </div>

              {/* Live Preview */}
              <div className="p-4 bg-brand-50 border border-brand-100 rounded-2xl text-xs text-brand-900 space-y-1">
                <span className="font-bold text-brand-950 block">الصافي المتوقع للراتب:</span>
                <p className="text-lg font-black text-brand-700">
                  {formatCurrency(
                    editingRecord.basicSalary +
                    editingRecord.overtimeAmount +
                    (editingRecord.bonuses + (adjustmentCategory === 'BONUS' ? Number(adjustmentAmount) : 0)) -
                    (editingRecord.deductions + (adjustmentCategory === 'DEDUCTION' ? Number(adjustmentAmount) : 0)),
                    currencySymbol
                  )}
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-brand-100">
                <button onClick={() => setEditingRecord(null)} className="px-4 py-2 bg-gray-100 text-gray-700 rounded-xl font-bold text-xs cursor-pointer">إلغاء</button>
                <button onClick={handleSaveEditedRecord} className="px-5 py-2 bg-brand-600 text-white rounded-xl font-bold text-xs cursor-pointer">حفظ التغييرات</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Popup 2: A4 Printable payslip template */}
      {viewingPayslip && (
        <div className="fixed inset-0 bg-brand-950/45 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-4xl rounded-3xl shadow-2xl border border-brand-100 overflow-hidden flex flex-col max-h-[90svh]">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-brand-100 flex items-center justify-between bg-brand-50/50 no-print">
              <h2 className="font-bold text-gray-800 text-sm">معاينة كشف الراتب الرسمي A4 جاهز للطباعة</h2>
              <div className="flex items-center gap-3">
                <button
                  onClick={handlePrint}
                  className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-md transition-all"
                >
                  <Printer size={14} />
                  <span>طباعة ورقية / حفظ PDF</span>
                </button>
                <button
                  onClick={() => setViewingPayslip(null)}
                  className="p-1.5 text-gray-400 hover:text-gray-600 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* A4 Payslip Paper area */}
            <div className="flex-1 overflow-y-auto p-6 md:p-12 bg-gray-100/50 scrollbar-thin">
              <div
                ref={printComponentRef}
                className="bg-white mx-auto shadow-sm p-8 max-w-[21cm] min-h-[29.7cm] border border-gray-300 rounded-sm font-sans text-xs leading-relaxed text-gray-900"
                style={{ direction: 'rtl' }}
              >
                {/* Payslip Header */}
                <div className="flex items-center justify-between border-b-2 border-brand-900 pb-6 mb-8">
                  <div className="space-y-1.5">
                    <h1 className="text-xl font-extrabold text-brand-950 tracking-wide">البورنو لخدمات تغليف الهدايا والزهور</h1>
                    <p className="text-gray-500 font-medium text-[10px]">قسم الموارد البشرية والشؤون المالية</p>
                    <span className="inline-block text-[9px] text-gray-400">غزة - شارع الشهداء - مقابل برج فلسطين</span>
                  </div>
                  <div className="text-left space-y-1">
                    <div className="w-12 h-12 rounded-xl bg-brand-950 text-white flex items-center justify-center font-bold text-lg mx-auto shadow-md">
                      <Gift size={26} />
                    </div>
                    <span className="text-[10px] font-bold text-brand-950 tracking-widest block text-center mt-1">البورنو</span>
                  </div>
                </div>

                <h2 className="text-center font-black text-sm text-gray-800 border py-2 bg-brand-50/50 border-brand-100 rounded-lg mb-8 uppercase tracking-wider">
                  كشف راتب موظف تفصيلي لشهر ({viewingPayslip.cycleId})
                </h2>

                {/* Employee details grid */}
                <div className="grid grid-cols-2 gap-y-4 border p-5 rounded-2xl border-gray-200 mb-8 bg-gray-50/40">
                  <div>
                    <span className="text-[10px] text-gray-400 font-bold block">اسم الموظف المستفيد:</span>
                    <span className="font-bold text-gray-800 text-sm">{viewingPayslip.employeeName}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-400 font-bold block">الرقم الوظيفي:</span>
                    <span className="font-bold text-gray-800 text-sm">{viewingPayslip.employeeNo}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-400 font-bold block">المسمى الوظيفي:</span>
                    <span className="font-bold text-gray-800 text-sm">{viewingPayslip.jobTitle}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-400 font-bold block">تاريخ إصدار الكشف:</span>
                    <span className="font-bold text-gray-800 text-sm">{new Date().toLocaleDateString('ar-SA')}</span>
                  </div>
                </div>

                {/* Salary details table */}
                <div className="space-y-4 mb-10">
                  <h3 className="font-bold text-gray-800 text-xs border-r-4 border-gold-500 pr-2">تفاصيل المفردات والأجور الموزعة</h3>
                  <table className="w-full text-right border-collapse text-xs border">
                    <thead>
                      <tr className="bg-gray-100 border-b border-gray-300 font-bold text-gray-700">
                        <th className="p-3">المكون المحاسبي</th>
                        <th className="p-3">التفاصيل والتبرير</th>
                        <th className="p-3 text-left">المبلغ المستحق ({currencySymbol})</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      <tr>
                        <td className="p-3 font-bold text-gray-800">الراتب الأساسي للشهر</td>
                        <td className="p-3 text-gray-500">الأجر الشهري المتفق عليه في العقد الرسمي</td>
                        <td className="p-3 text-left font-semibold text-gray-700">{formatCurrency(viewingPayslip.basicSalary, currencySymbol)}</td>
                      </tr>
                      <tr className="bg-gray-50">
                        <td className="p-3 font-bold text-gray-800">ملخص أيام الدوام</td>
                        <td className="p-3 text-gray-500">حضور: {viewingPayslip.presentDays ?? 0} يوم — غياب: {viewingPayslip.absentDays ?? 0} يوم</td>
                        <td className="p-3 text-left font-semibold text-gray-700">—</td>
                      </tr>
                      {(viewingPayslip.absenceDeduction ?? 0) > 0 && (
                        <tr>
                          <td className="p-3 font-bold text-red-800">خصم الغياب</td>
                          <td className="p-3 text-gray-500">{viewingPayslip.absentDays ?? 0} يوم غياب × الراتب الأساسي ÷ 26</td>
                          <td className="p-3 text-left font-semibold text-red-600">-{formatCurrency(viewingPayslip.absenceDeduction ?? 0, currencySymbol)}</td>
                        </tr>
                      )}
                      {(viewingPayslip.lateMinutes ?? 0) > 0 && (
                        <tr>
                          <td className="p-3 font-bold text-orange-800">خصم التأخير</td>
                          <td className="p-3 text-gray-500">{viewingPayslip.lateMinutes} دقيقة ({viewingPayslip.lateHours ?? 0} ساعة) مسجلة في الحضور</td>
                          <td className="p-3 text-left font-semibold text-orange-600">-{formatCurrency(viewingPayslip.lateDeduction ?? 0, currencySymbol)}</td>
                        </tr>
                      )}
                      <tr>
                        <td className="p-3 font-bold text-gray-800">أجور الساعات الإضافية</td>
                        <td className="p-3 text-gray-500">إجمالي {formatHours(viewingPayslip.overtimeHours)} ساعة دوام إضافي معتمد</td>
                        <td className="p-3 text-left font-semibold text-green-700">+{formatCurrency(viewingPayslip.overtimeAmount, currencySymbol)}</td>
                      </tr>
                      {(viewingPayslip.transactions || []).map(t => (
                        <tr key={t.id}>
                          <td className={`p-3 font-bold ${t.category === 'BONUS' ? 'text-green-800' : 'text-red-800'}`}>
                            {t.title}
                          </td>
                          <td className="p-3 text-gray-500">{t.typeName} - {t.date}</td>
                          <td className={`p-3 text-left font-semibold ${t.category === 'BONUS' ? 'text-green-700' : 'text-red-600'}`}>
                            {t.category === 'BONUS' ? '+' : '-'}{formatCurrency(t.amount, currencySymbol)}
                          </td>
                        </tr>
                      ))}
                      {/* For backward compatibility if there are bonuses without transactions */}
                      {(!viewingPayslip.transactions || viewingPayslip.transactions.length === 0) && viewingPayslip.bonuses > 0 && (
                        <tr>
                          <td className="p-3 font-bold text-green-800">مكافآت وتعديلات سابقة</td>
                          <td className="p-3 text-gray-500">مكافآت مجمعة في النظام القديم</td>
                          <td className="p-3 text-left font-semibold text-green-700">+{formatCurrency(viewingPayslip.bonuses, currencySymbol)}</td>
                        </tr>
                      )}
                      {(!viewingPayslip.transactions || viewingPayslip.transactions.length === 0) && viewingPayslip.deductions > 0 && (
                        <tr>
                          <td className="p-3 font-bold text-red-800">خصومات واستقطاعات سابقة</td>
                          <td className="p-3 text-gray-500">خصومات مجمعة في النظام القديم</td>
                          <td className="p-3 text-left font-semibold text-red-600">-{formatCurrency(viewingPayslip.deductions, currencySymbol)}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Final Net Salary display */}
                <div className="flex justify-end mb-12">
                  <div className="w-1/2 p-5 bg-brand-950 text-white rounded-2xl flex items-center justify-between shadow-md">
                    <div>
                      <span className="text-[10px] text-brand-300 font-bold block">صافي الراتب المستحق النهائي</span>
                      <span className="text-[9px] text-brand-400 block mt-0.5">(شامل الإضافي والمكافآت بعد الخصم)</span>
                    </div>
                    <span className="text-xl font-black text-gold-300">{formatCurrency(viewingPayslip.netSalary, currencySymbol)}</span>
                  </div>
                </div>

                {/* Bank / Transfer note */}
                <div className="p-4 bg-gold-50/50 border border-gold-100 rounded-xl mb-12 flex items-center gap-3">
                  <Building size={16} className="text-gold-700" />
                  <p className="text-[10px] text-gold-900 leading-relaxed">
                    <strong>تنويه محاسبي:</strong> يتم تحويل هذا الراتب تلقائياً لحساب الموظف البنكي المعتمد المسجل في ملفه الشخصي بحلول نهاية الدورة المالية الجارية.
                  </p>
                </div>

                {/* Signatures */}
                <div className="grid grid-cols-2 gap-8 text-center mt-12 pt-8 border-t border-dashed border-gray-300">
                  <div className="space-y-4">
                    <span className="font-bold text-gray-600 block text-[10px]">توقيع المشرف المالي / المحاسب</span>
                    <div className="h-10"></div>
                    <span className="text-gray-400 text-[10px] block">أحمد مراد - المحاسب</span>
                  </div>
                  <div className="space-y-4">
                    <span className="font-bold text-gray-600 block text-[10px]">توقيع الموظف المستفيد</span>
                    <div className="h-10"></div>
                    <span className="text-gray-400 text-[10px] block">أقر باستلام المستحقات الجارية</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      <ConfirmModal
        isOpen={Boolean(generateConfirm)}
        title={generateConfirm?.isReplacement ? "تأكيد تحديث الكشف المبدئي ومزامنة الرواتب" : "تأكيد توليد كشف الرواتب"}
        description={generateConfirm?.isReplacement ? `سيتم تحديث مسودة شهر (${generateConfirm?.month} - ${generateConfirm?.year}) وإعادة حساب الكشف بالكامل بالرواتب الأساسية المحدثة لجميع الموظفين وأحدث سجلات الحضور والغياب والإضافي.` : `سيتم توليد كشف رواتب تلقائي لشهر (${generateConfirm?.month} - ${generateConfirm?.year}) لجميع الموظفين النشطين بالرواتب الأساسية المعتمدة الحالية.`}
        confirmText={generateConfirm?.isReplacement ? "إعادة الحساب وتحديث الرواتب" : "توليد الكشف"}
        cancelText="إلغاء"
        variant="info"
        onConfirm={handleGenerateCycle}
        onCancel={() => setGenerateConfirm(null)}
      />
      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        title="تأكيد حذف سجل الراتب"
        description={`سيتم حذف سجل الراتب للموظف "${deleteTarget?.employeeName ?? ''}".`}
        confirmText="حذف السجل"
        cancelText="إلغاء"
        variant="danger"
        onConfirm={confirmDeleteSalaryRecord}
        onCancel={() => setDeleteTarget(null)}
      />
      <ConfirmModal
        isOpen={approveConfirmOpen}
        title="تأكيد اعتماد كشف الرواتب"
        description="سيتم اعتماد الكشف، ولن تتمكن من تعديل السجلات أو حذفها أو إعادة الحساب التلقائي بعد الاعتماد."
        confirmText="اعتماد (Approve)"
        cancelText="إلغاء"
        variant="info"
        onConfirm={confirmApproveCycle}
        onCancel={() => setApproveConfirmOpen(false)}
      />
      <ConfirmModal
        isOpen={paidConfirmOpen}
        title="تأكيد صرف كشف الرواتب"
        description="سيتم صرف الكشف وتحويل حالته إلى مدفوع نهائياً."
        confirmText="صرف نهائي (Locked)"
        cancelText="إلغاء"
        variant="warning"
        onConfirm={confirmMarkCyclePaid}
        onCancel={() => setPaidConfirmOpen(false)}
      />
      <ConfirmModal
        isOpen={deleteCycleConfirm}
        title="تأكيد حذف كشف الرواتب بالكامل"
        description="سيتم حذف الكشف وجميع السجلات المتعلقة به. هذا الإجراء لا يمكن التراجع عنه."
        confirmText="حذف الكشف"
        cancelText="إلغاء"
        variant="danger"
        onConfirm={confirmDeleteCycle}
        onCancel={() => setDeleteCycleConfirm(false)}
      />
    </div>
  );
};
export default Salaries;
