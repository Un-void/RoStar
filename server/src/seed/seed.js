/* eslint-disable no-console */
/**
 * Idempotent demo seed.
 *   npm run seed            -> seeds only when the database is empty
 *   npm run seed -- --force -> wipes operational collections and reseeds
 */
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/db');
const data = require('./data');

const OperatingRule = require('../models/OperatingRule');
const User = require('../models/User');
const Pod = require('../models/Pod');
const Employee = require('../models/Employee');
const Brand = require('../models/Brand');
const ProcessModel = require('../models/Process');
const ResourceAllocation = require('../models/ResourceAllocation');
const PublicHoliday = require('../models/PublicHoliday');
const LeaveRequest = require('../models/LeaveRequest');
const CompOff = require('../models/CompOff');
const EmployeeAvailability = require('../models/EmployeeAvailability');
const { monthDates, weekday } = require('../utils/dates');
const { syncEmployeeAllocations } = require('../services/allocation.service');
const rosterService = require('../services/roster.service');

function shiftMonth(month, delta) {
  const [year, m] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

function monthHolidays(month) {
  const dates = monthDates(month);
  const found = [];
  for (const [mmdd, name] of Object.entries(data.HOLIDAYS_BY_MONTH_DAY)) {
    const date = `${month.slice(0, 4)}-${mmdd}`;
    if (dates.includes(date)) found.push({ date, name });
  }
  return found;
}

async function seed({ force = false } = {}) {
  await connectDatabase();
  const existing = await Employee.countDocuments();
  if (existing > 0 && !force) {
    console.log(`[seed] Database already contains ${existing} employees. Skipping (use --force to reset).`);
    return { skipped: true };
  }

  const collections = await mongoose.connection.db.collections();
  for (const collection of collections) {
    await collection.deleteMany({});
  }
  console.log('[seed] Cleared collections.');

  const today = new Date();
  const curMonth = today.toISOString().slice(0, 7);
  const nextMonth = shiftMonth(curMonth, 1);
  const prevMonth = shiftMonth(curMonth, -1);
  const curDates = monthDates(curMonth);
  const nextDates = monthDates(nextMonth);

  // 1. Operating rules
  await OperatingRule.create({
    key: 'default',
    orgName: 'RoStar',
    timezone: 'Asia/Kolkata',
    defaultMaxDailyWorkload: 8,
    workdayUnits: 4,
    minWeeklyOffs: 1,
    maxConsecutiveWorkingDays: 6,
    blockPublishOnCritical: true,
    requireSkillMatch: true,
    allowMultipleProcessesPerDay: true,
    fairnessTolerancePct: 25,
  });

  // 2. Pods
  const podByCode = {};
  for (const pod of data.pods) {
    podByCode[pod.code] = await Pod.create({
      code: pod.code,
      name: pod.name,
      focus: pod.focus,
      description: pod.description,
      status: 'active',
    });
  }

  // 3. Employees
  const employeesByEmpId = {};
  for (const def of data.employees) {
    const created = await Employee.create({
      empId: def.empId,
      name: def.name,
      email: def.email,
      phone: `+91-98${String(10000000 + Number(def.empId.replace('EMP-', '')) * 137).slice(0, 8)}`,
      designation: def.designation,
      pod: podByCode[def.pod]._id,
      skills: def.skills || [],
      status: def.status || 'active',
      isPodLead: Boolean(def.isPodLead),
      weeklyOffDays: def.weeklyOffDays || [0],
      maxDailyWorkload: def.maxDailyWorkload || 8,
      preferences: {
        notes: def.notes || '',
        preferredProcesses: [], // filled after processes exist
        preferredShift: 'General',
      },
      availabilityNotes: def.notes || '',
      joinedAt: def.joinedAt || '',
    });
    employeesByEmpId[def.empId] = created;
  }
  for (const pod of data.pods) {
    const lead = data.employees.find((employee) => employee.pod === pod.code && employee.isPodLead);
    if (lead) {
      await Pod.updateOne({ _id: podByCode[pod.code]._id }, { $set: { lead: employeesByEmpId[lead.empId]._id } });
    }
  }

  // 4. Users (credentials come from environment)
  const manager = await User.create({
    name: 'Meera Raghavan',
    email: env.seed.managerEmail.toLowerCase(),
    passwordHash: await User.hashPassword(env.seed.managerPassword),
    role: 'manager',
    active: true,
  });
  const leadUsers = [];
  for (const pod of data.pods) {
    const lead = data.employees.find((employee) => employee.pod === pod.code && employee.isPodLead);
    const leadUser = await User.create({
      name: lead.name,
      email: `lead.${pod.name.toLowerCase()}@pvn.demo`,
      passwordHash: await User.hashPassword(env.seed.leadPassword),
      role: 'pod_lead',
      pod: podByCode[pod.code]._id,
      employee: employeesByEmpId[lead.empId]._id,
      active: true,
    });
    leadUsers.push(leadUser);
  }

  // 5. Brands + processes
  const brandByCode = {};
  for (const def of data.brands) {
    brandByCode[def.code] = await Brand.create({
      code: def.code,
      name: def.name,
      description: def.description,
      resourceModel: def.resourceModel,
      operatingDays: def.operatingDays,
      closedOnPublicHolidays: def.closedOnPublicHolidays,
      priority: def.priority,
      coverageNotes: def.coverageNotes,
      status: 'active',
    });
  }
  const processByKey = {};
  for (const def of data.processes) {
    const template = data.PROCESS_DEFS[def.code];
    const created = await ProcessModel.create({
      brand: brandByCode[def.brand]._id,
      code: def.code,
      name: template.name,
      description: def.description || template.description,
      operatingDays: def.operatingDays,
      closedOnPublicHolidays: def.closedOnPublicHolidays,
      minStaffing: def.minStaffing,
      minStaffingByDay: def.minStaffingByDay || {},
      skillsRequired: template.skillsRequired,
      workloadUnits: 4,
      sla: template.sla,
      status: 'active',
    });
    processByKey[`${def.brand}:${def.code}`] = created;
  }

  // 6. Preferred processes + allocations
  for (const def of data.employees) {
    if (!def.preferred?.length) continue;
    const ids = def.preferred.map((key) => processByKey[key]?._id).filter(Boolean);
    if (ids.length) {
      await Employee.updateOne({ _id: employeesByEmpId[def.empId]._id }, { $set: { 'preferences.preferredProcesses': ids } });
    }
  }
  const touchedEmployees = new Set();
  for (const [empId, processKey, isPrimary] of data.allocationDefs) {
    const process = processByKey[processKey];
    if (!process) throw new Error(`Seed error: unknown process ${processKey}`);
    await ResourceAllocation.create({
      employee: employeesByEmpId[empId]._id,
      brand: process.brand,
      process: process._id,
      workloadUnits: process.workloadUnits,
      effectiveFrom: '2000-01-01',
      status: 'active',
      isPrimary,
      note: 'Seeded allocation',
      createdBy: manager._id,
    });
    touchedEmployees.add(empId);
  }
  for (const empId of touchedEmployees) {
    await syncEmployeeAllocations(employeesByEmpId[empId]._id);
  }

  // 7. Public holidays (national fixed dates inside the two seeded months + scoped examples)
  const holidayRows = [...monthHolidays(curMonth), ...monthHolidays(nextMonth)].map((holiday) => ({
    date: holiday.date,
    name: holiday.name,
    scope: 'global',
  }));
  if (!holidayRows.some((holiday) => holiday.date.startsWith(curMonth))) {
    holidayRows.push({ date: `${curMonth}-10`, name: 'Regional Foundation Day', scope: 'global' });
  }
  holidayRows.push({
    date: `${nextMonth}-02`,
    name: 'Annual Inventory Count',
    scope: 'brand',
    brand: brandByCode['B-URB']._id,
    note: 'UrbanKart warehouse and catalogue freeze.',
  });
  holidayRows.push({
    date: `${nextMonth}-05`,
    name: 'CRM Platform Maintenance',
    scope: 'process',
    process: processByKey['B-NIM:RET']._id,
    note: 'Retention tooling unavailable for the day.',
  });
  await PublicHoliday.insertMany(holidayRows);

  // 8. Comp-off ledger
  await CompOff.insertMany([
    { employee: employeesByEmpId['EMP-032']._id, earnedOn: `${curMonth}-13`, days: 1, status: 'available', note: 'Covered extra Sunday NDR queue', createdBy: manager._id },
    { employee: employeesByEmpId['EMP-031']._id, earnedOn: `${curMonth}-07`, days: 1, status: 'available', note: 'Absorbed additional ACC volume', createdBy: manager._id },
    { employee: employeesByEmpId['EMP-022']._id, earnedOn: `${prevMonth}-28`, days: 1, status: 'used', usedOn: `${curMonth}-03`, note: 'Worked on weekly off', createdBy: manager._id },
  ]);

  // 9. Leave requests
  const compOffDay = weekday(`${nextMonth}-15`) === 0 ? `${nextMonth}-16` : `${nextMonth}-15`;
  const leaveRows = [
    {
      employee: employeesByEmpId['EMP-016']._id,
      leaveType: 'Casual Leave',
      startDate: `${curMonth}-21`,
      endDate: `${curMonth}-22`,
      days: 2,
      reason: 'Family function',
      status: 'approved',
      requestedBy: leadUsers[1]._id,
      decidedBy: manager._id,
      decidedAt: new Date(),
      decisionNote: 'Approved — no client allocations affected.',
    },
    {
      employee: employeesByEmpId['EMP-002']._id,
      leaveType: 'Casual Leave',
      startDate: `${nextMonth}-12`,
      endDate: `${nextMonth}-14`,
      days: 3,
      reason: 'Family wedding travel',
      status: 'pending',
      requestedBy: leadUsers[0]._id,
    },
    {
      employee: employeesByEmpId['EMP-027']._id,
      leaveType: 'Sick Leave',
      startDate: `${nextMonth}-08`,
      endDate: `${nextMonth}-09`,
      days: 2,
      reason: 'Medical review',
      status: 'pending',
      requestedBy: leadUsers[2]._id,
    },
    {
      employee: employeesByEmpId['EMP-032']._id,
      leaveType: 'Comp Off',
      startDate: compOffDay,
      endDate: compOffDay,
      days: 1,
      reason: 'Comp-off for Sunday coverage',
      status: 'pending',
      requestedBy: leadUsers[2]._id,
    },
    {
      employee: employeesByEmpId['EMP-019']._id,
      leaveType: 'Earned Leave',
      startDate: `${prevMonth}-10`,
      endDate: `${prevMonth}-11`,
      days: 2,
      reason: 'Personal travel',
      status: 'approved',
      requestedBy: manager._id,
      decidedBy: manager._id,
      decidedAt: new Date(),
      decisionNote: 'Approved',
    },
  ];
  await LeaveRequest.insertMany(leaveRows);

  // 10. Date-specific availability (a planned training day, no coverage impact expected)
  let trainingDay = `${nextMonth}-14`;
  if (weekday(trainingDay) === 4) trainingDay = `${nextMonth}-15`;
  await EmployeeAvailability.create({
    employee: employeesByEmpId['EMP-024']._id,
    date: trainingDay,
    available: false,
    type: 'unavailable',
    reason: 'CRM certification training',
    createdBy: manager._id,
  });

  // 11. Rosters: current month published, next month left as a validated draft
  console.log(`[seed] Generating ${curMonth} roster…`);
  const current = await rosterService.generateRoster({ month: curMonth, user: manager });
  console.log(`[seed] ${curMonth}: ${current.roster.summary.assignments} assignments, coverage ${current.roster.summary.coveragePct}%, critical ${current.roster.summary.critical}, warnings ${current.roster.summary.warnings}`);
  try {
    await rosterService.publishRoster(current.roster._id, manager);
    console.log(`[seed] ${curMonth} roster published (v${current.roster.version}).`);
  } catch (error) {
    console.log(`[seed] ${curMonth} roster left as draft: ${error.message}`);
  }

  console.log(`[seed] Generating ${nextMonth} roster draft…`);
  const next = await rosterService.generateRoster({ month: nextMonth, user: manager });
  console.log(`[seed] ${nextMonth}: ${next.roster.summary.assignments} assignments, coverage ${next.roster.summary.coveragePct}%, critical ${next.roster.summary.critical}, warnings ${next.roster.summary.warnings}`);

  const counts = {
    pods: await Pod.countDocuments(),
    employees: await Employee.countDocuments(),
    activeEmployees: await Employee.countDocuments({ status: 'active' }),
    brands: await Brand.countDocuments(),
    processes: await ProcessModel.countDocuments(),
    allocations: await ResourceAllocation.countDocuments(),
    rosters: await require('../models/Roster').countDocuments(),
    leaves: await LeaveRequest.countDocuments(),
    holidays: await PublicHoliday.countDocuments(),
  };
  console.log('[seed] Done.', JSON.stringify(counts));
  return { counts, curMonth, nextMonth, credentials: { manager: manager.email, leads: leadUsers.map((user) => user.email) } };
}

/**
 * Recreate any configured demo login account that is missing from the database
 * without touching existing accounts or their passwords. Keeps documented
 * sign-ins working on partially seeded/restored databases.
 */
async function ensureSeedAccounts() {
  const created = [];
  const managerEmail = env.seed.managerEmail.toLowerCase().trim();
  if (!(await User.exists({ email: managerEmail }))) {
    await User.create({
      name: 'Meera Raghavan',
      email: managerEmail,
      passwordHash: await User.hashPassword(env.seed.managerPassword),
      role: 'manager',
      active: true,
    });
    created.push(managerEmail);
  }

  for (const pod of data.pods) {
    const email = `lead.${pod.name.toLowerCase()}@pvn.demo`;
    if (await User.exists({ email })) continue;
    const podDoc = await Pod.findOne({ code: pod.code });
    if (!podDoc) continue;
    const lead = data.employees.find((employee) => employee.pod === pod.code && employee.isPodLead);
    const employeeDoc = lead ? await Employee.findOne({ empId: lead.empId }) : null;
    await User.create({
      name: lead?.name || `${pod.name} Lead`,
      email,
      passwordHash: await User.hashPassword(env.seed.leadPassword),
      role: 'pod_lead',
      pod: podDoc._id,
      employee: employeeDoc?._id || null,
      active: true,
    });
    created.push(email);
  }

  if (created.length) {
    console.log(`[seed] Restored missing demo login accounts: ${created.join(', ')}`);
  }
  return { created };
}

if (require.main === module) {
  const force = process.argv.includes('--force') || env.seed.force;
  seed({ force })
    .then(async () => {
      await disconnectDatabase();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error('[seed] Failed:', error);
      await disconnectDatabase();
      process.exit(1);
    });
}

module.exports = { seed, ensureSeedAccounts };
