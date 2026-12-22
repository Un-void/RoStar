/* eslint-env vitest */
/**
 * Integration tests: real Express app + real MongoDB test database.
 * The database is seeded through the same idempotent seed script used in development.
 */
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI_TEST || 'mongodb://127.0.0.1:27017/roster_intelligence_test';
process.env.JWT_SECRET = 'test-secret-rostar-0123456789abcdef';
process.env.SEED_MANAGER_EMAIL = 'manager@test.demo';
process.env.SEED_MANAGER_PASSWORD = 'Manager@123';
process.env.SEED_LEAD_PASSWORD = 'PodLead@123';

const mongoose = require('mongoose');
const request = require('supertest');
const app = require('../src/app');
const { connectDatabase, disconnectDatabase } = require('../src/config/db');
const { seed, ensureSeedAccounts } = require('../src/seed/seed');
const User = require('../src/models/User');
const { monthDates, weekday } = require('../src/utils/dates');
const Roster = require('../src/models/Roster');
const RosterEntry = require('../src/models/RosterEntry');
const LeaveRequest = require('../src/models/LeaveRequest');
const Employee = require('../src/models/Employee');
const AuditLog = require('../src/models/AuditLog');
const ScenarioSimulation = require('../src/models/ScenarioSimulation');

const MANAGER = { email: 'manager@test.demo', password: 'Manager@123' };
const LEAD_PASSWORD = 'PodLead@123';
const JUNE = '2027-06';
const JULY = '2027-07';
const AUGUST = '2027-08';
const CUR = new Date().toISOString().slice(0, 7);

const s = {};

const nthWeekday = (month, dow, n) => monthDates(month).filter((date) => weekday(date) === dow)[n - 1];

async function loginAs(email, password) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  expect(res.status, `login failed for ${email}: ${JSON.stringify(res.body)}`).toBe(200);
  return { agent, user: res.body.user, token: res.body.token, setCookie: res.headers['set-cookie'] || [] };
}

async function api(method, path, { agent = s.manager.agent, body } = {}) {
  const req = agent[method](path);
  return body === undefined ? req : req.send(body);
}

async function generateRoster(month) {
  const res = await api('post', '/api/rosters/generate', { body: { month } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.roster;
}

async function rosterDetail(id, agent = s.manager.agent) {
  const res = await api('get', `/api/rosters/${id}`, { agent });
  expect(res.status).toBe(200);
  return res.body;
}

beforeAll(async () => {
  await connectDatabase();
  await mongoose.connection.dropDatabase();
  await seed({ force: true });

  s.manager = await loginAs(MANAGER.email, MANAGER.password);
  s.lead = await loginAs('lead.alpha@pvn.demo', LEAD_PASSWORD);

  const pods = (await api('get', '/api/pods')).body.pods;
  s.pods = pods;
  s.podAlpha = pods.find((pod) => pod.code === 'POD-ALPHA');
  s.podBravo = pods.find((pod) => pod.code === 'POD-BRAVO');
  s.podCharlie = pods.find((pod) => pod.code === 'POD-CHARLIE');

  const employees = (await api('get', '/api/employees')).body.employees;
  s.emp = Object.fromEntries(employees.map((employee) => [employee.empId, employee]));

  const brands = (await api('get', '/api/brands')).body.brands;
  s.brands = Object.fromEntries(brands.map((brand) => [brand.code, brand]));

  const processes = (await api('get', '/api/processes')).body.processes;
  s.processes = {};
  for (const process of processes) {
    s.processes[`${process.brand.code}:${process.code}`] = process;
  }
}, 180000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await disconnectDatabase();
  }
});

// ---------------------------------------------------------------------------
// Authentication and session security
// ---------------------------------------------------------------------------
describe('Authentication and session security', () => {
  it('exposes an unauthenticated health endpoint', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('answers the public session probe with 200 and null user when signed out', async () => {
    const res = await request(app).get('/api/auth/session');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: null });
  });

  it('rejects unauthenticated access to every protected area', async () => {
    for (const path of ['/api/employees', '/api/dashboard', '/api/rosters', `/api/coverage?month=${CUR}`, '/api/settings/rules', '/api/reports/summary']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(401);
      expect(res.body.error).toBe('Authentication required');
    }
    const post = await request(app).post('/api/rosters/generate').send({ month: JUNE });
    expect(post.status).toBe(401);
  });

  it('rejects invalid credentials with a generic message and records a failed login', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: MANAGER.email, password: 'wrong-password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid email or password.');
    const unknown = await request(app).post('/api/auth/login').send({ email: 'nobody@pvn.demo', password: 'whatever' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('Invalid email or password.');
    const failed = await AuditLog.findOne({ action: 'auth.login_failed', actorName: MANAGER.email }).lean();
    expect(failed).toBeTruthy();
  });

  it('requires both email and password', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: MANAGER.email });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/password/i);
  });

  it('logs in with env-seeded credentials, sets a JWT httpOnly cookie, and returns the session user', async () => {
    expect(s.manager.user.email).toBe(MANAGER.email);
    expect(s.manager.user.role).toBe('manager');
    expect(s.manager.user.name).toBe('Meera Raghavan');
    const cookie = s.manager.setCookie.find((value) => value.startsWith('rostar_session='));
    expect(cookie).toBeTruthy();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const me = await api('get', '/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(MANAGER.email);
    expect(me.body.user).not.toHaveProperty('passwordHash');
    const session = await api('get', '/api/auth/session');
    expect(session.status).toBe(200);
    expect(session.body.user.email).toBe(MANAGER.email);
  });

  it('accepts the Bearer token fallback in addition to cookies', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${s.manager.token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('manager');
    const tampered = await request(app).get('/api/auth/me').set('Authorization', `${s.manager.token}x`);
    expect(tampered.status).toBe(401);
  });

  it('restores a missing configured demo account on startup without touching existing accounts', async () => {
    await User.deleteOne({ email: 'lead.delta@pvn.demo' });
    const repair = await ensureSeedAccounts();
    expect(repair.created).toContain('lead.delta@pvn.demo');
    expect(repair.created).not.toContain(MANAGER.email);
    const before = await User.findOne({ email: MANAGER.email }).select('+passwordHash').lean();
    await ensureSeedAccounts();
    const after = await User.findOne({ email: MANAGER.email }).select('+passwordHash').lean();
    expect(after.passwordHash).toBe(before.passwordHash);
    const restored = await loginAs('lead.delta@pvn.demo', LEAD_PASSWORD);
    expect(restored.user.podName).toBe('Delta');
  });

  it('clears the session on logout and rejects the old cookie afterwards', async () => {
    const temp = await loginAs(MANAGER.email, MANAGER.password);
    expect((await temp.agent.get('/api/auth/me')).status).toBe(200);
    const out = await temp.agent.post('/api/auth/logout');
    expect(out.status).toBe(200);
    const cleared = (out.headers['set-cookie'] || []).find((value) => value.startsWith('rostar_session='));
    expect(cleared).toMatch(/rostar_session=;/);
    expect((await temp.agent.get('/api/auth/me')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Role-based access control (Scenario 8) and pod-lead scope
// ---------------------------------------------------------------------------
describe('Role restrictions and pod-lead scoping', () => {
  it('identifies pod-lead sessions with their pod', async () => {
    expect(s.lead.user.role).toBe('pod_lead');
    expect(s.lead.user.podName).toBe('Alpha');
    expect(s.lead.user.pod).toBe(String(s.podAlpha._id));
  });

  it('denies every manager-only endpoint to a pod lead with 403', async () => {
    const anyId = '507f1f77bcf86cd799439011';
    const cases = [
      ['post', '/api/employees', { empId: 'EMP-X', name: 'X', email: 'x@pvn.demo', designation: 'X' }],
      ['patch', `/api/employees/${s.emp['EMP-001']._id}`, { name: 'Changed' }],
      ['delete', `/api/employees/${s.emp['EMP-001']._id}`, undefined],
      ['put', `/api/employees/${s.emp['EMP-001']._id}/availability`, { date: '2027-10-01', available: false }],
      ['post', '/api/pods', { code: 'POD-X', name: 'X' }],
      ['patch', `/api/pods/${s.podAlpha._id}`, { name: 'X' }],
      ['delete', `/api/pods/${s.podBravo._id}`, undefined],
      ['post', '/api/brands', { code: 'B-X', name: 'X' }],
      ['patch', `/api/brands/${s.brands['B-SAF']._id}`, { name: 'X' }],
      ['delete', `/api/brands/${s.brands['B-SAF']._id}`, undefined],
      ['post', '/api/processes', { brand: s.brands['B-SAF']._id, code: 'XX', name: 'X' }],
      ['patch', `/api/processes/${s.processes['B-SAF:CS']._id}`, { minStaffing: 2 }],
      ['delete', `/api/processes/${s.processes['B-SAF:CS']._id}`, undefined],
      ['post', '/api/allocations', { employee: s.emp['EMP-001']._id, process: s.processes['B-SAF:CS']._id }],
      ['patch', `/api/allocations/${anyId}`, { workloadUnits: 2 }],
      ['delete', `/api/allocations/${anyId}`, undefined],
      ['post', '/api/rosters/generate', { month: JUNE }],
      ['post', `/api/rosters/${anyId}/validate`, {}],
      ['post', `/api/rosters/${anyId}/publish`, {}],
      ['post', `/api/rosters/${anyId}/entries`, { date: `${JUNE}-01`, employee: s.emp['EMP-001']._id, status: 'weekly_off' }],
      ['delete', `/api/rosters/${anyId}/entries/${anyId}`, undefined],
      ['patch', `/api/suggestions/${anyId}`, { status: 'accepted' }],
      ['patch', `/api/conflicts/${anyId}`, { status: 'acknowledged' }],
      ['put', '/api/settings/rules', { fairnessTolerancePct: 30 }],
      ['get', '/api/settings/users', undefined],
      ['post', '/api/settings/users', { name: 'X', email: 'x@pvn.demo', password: 'Password@123', role: 'manager' }],
      ['patch', `/api/settings/users/${anyId}`, { active: false }],
      ['get', '/api/simulations', undefined],
      ['post', '/api/simulations', { rosterId: anyId, change: { type: 'capacity_change', params: {} } }],
      ['get', `/api/simulations/${anyId}`, undefined],
      ['post', `/api/simulations/${anyId}/apply`, {}],
      ['post', `/api/simulations/${anyId}/discard`, {}],
      ['get', '/api/reports/audit', undefined],
      ['post', '/api/leaves/comp-offs', { employee: s.emp['EMP-001']._id, earnedOn: '2027-07-01' }],
      ['post', `/api/leaves/${anyId}/approve`, {}],
      ['post', `/api/leaves/${anyId}/reject`, {}],
      ['post', `/api/leaves/${anyId}/cancel`, {}],
      ['post', '/api/holidays', { date: '2027-09-01', name: 'X' }],
      ['delete', `/api/holidays/${anyId}`, undefined],
    ];
    for (const [method, path, body] of cases) {
      const req = request(app)[method](path).set('Cookie', s.lead.setCookie.map((c) => c.split(';')[0]).join('; '));
      const res = await (body === undefined ? req : req.send(body));
      expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403);
      expect(res.body.error, `${method.toUpperCase()} ${path}`).toBe('Manager role required.');
    }
  });

  it('allows a pod lead to read operating rules but not change them', async () => {
    const rules = await request(app).get('/api/settings/rules').set('Authorization', `Bearer ${s.lead.token}`);
    expect(rules.status).toBe(200);
    expect(rules.body.rules.defaultMaxDailyWorkload).toBe(8);
  });

  it('scopes the employee directory and single-employee reads to the pod lead’s own pod', async () => {
    const leadAgent = s.lead.agent;
    const list = await api('get', '/api/employees', { agent: leadAgent });
    expect(list.status).toBe(200);
    expect(list.body.employees).toHaveLength(7);
    expect(list.body.employees.map((employee) => employee.empId).sort()).toEqual([
      'EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005', 'EMP-006', 'EMP-007',
    ]);
    expect(list.body.employees.every((employee) => employee.pod.code === 'POD-ALPHA')).toBe(true);

    const crossPodQuery = await api('get', `/api/employees?pod=${s.podBravo._id}`, { agent: leadAgent });
    expect(crossPodQuery.status).toBe(403);

    const own = await api('get', `/api/employees/${s.emp['EMP-003']._id}`, { agent: leadAgent });
    expect(own.status).toBe(200);
    expect(own.body.employee.empId).toBe('EMP-003');

    const other = await api('get', `/api/employees/${s.emp['EMP-017']._id}`, { agent: leadAgent });
    expect(other.status).toBe(403);
    expect(other.body.error).toContain('own pod');
  });

  it('shows a pod lead only their own pod in pods and allocations', async () => {
    const pods = await api('get', '/api/pods', { agent: s.lead.agent });
    expect(pods.status).toBe(200);
    expect(pods.body.pods.map((pod) => pod.code)).toEqual(['POD-ALPHA']);

    const allocations = await api('get', '/api/allocations', { agent: s.lead.agent });
    expect(allocations.status).toBe(200);
    expect(allocations.body.allocations.length).toBeGreaterThan(0);
    expect(allocations.body.allocations.every((allocation) => allocation.employee.pod === String(s.podAlpha._id))).toBe(true);
  });

  it('filters roster detail to the pod lead’s pod and rejects another pod filter', async () => {
    const latest = await api('get', `/api/rosters/latest?month=${CUR}`, { agent: s.lead.agent });
    expect(latest.status).toBe(200);
    expect(latest.body.roster.status).toBe('published');
    expect(latest.body.entries.length).toBeGreaterThan(0);
    for (const entry of latest.body.entries) {
      expect(entry.employee.pod).toBe(String(s.podAlpha._id));
    }
    const forbidden = await api('get', `/api/rosters/latest?month=${CUR}&pod=${s.podBravo._id}`, { agent: s.lead.agent });
    expect(forbidden.status).toBe(403);
  });

  it('limits coverage intelligence to processes the pod is allocated to', async () => {
    const managerCoverage = await api('get', `/api/coverage?month=${CUR}`);
    expect(managerCoverage.status).toBe(200);
    expect(managerCoverage.body.coverage.summary.processes).toBe(36);

    const leadCoverage = await api('get', `/api/coverage?month=${CUR}`, { agent: s.lead.agent });
    expect(leadCoverage.status).toBe(200);
    const processes = leadCoverage.body.coverage.processes;
    expect(processes).toHaveLength(14);
    expect(new Set(processes.map((process) => process.brandCode))).toEqual(
      new Set(['B-SAF', 'B-KUM', 'B-MEH', 'B-DES', 'B-PAG', 'B-MIT', 'B-CHA'])
    );
    expect(leadCoverage.body.coverage.summary.pct).toBe(100);
  });

  it('scopes reports, leaves and comp-offs to the pod lead’s pod', async () => {
    const report = await api('get', `/api/reports/summary?month=${CUR}`, { agent: s.lead.agent });
    expect(report.status).toBe(200);
    expect(report.body.scope.label).toBe('Pod report');
    expect(report.body.utilisation).toHaveLength(7);

    const leaves = await api('get', '/api/leaves', { agent: s.lead.agent });
    expect(leaves.status).toBe(200);
    expect(leaves.body.leaves.length).toBeGreaterThan(0);
    expect(leaves.body.leaves.every((leave) => String(leave.employee.pod._id) === String(s.podAlpha._id))).toBe(true);

    const csv = await api('get', `/api/reports/export?type=roster&month=${CUR}`, { agent: s.lead.agent });
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Alpha');
    expect(csv.text).not.toContain('"Bravo"');
  });

  it('lets a pod lead raise leave only for their pod and forces it to pending', async () => {
    const own = await api('post', '/api/leaves', {
      agent: s.lead.agent,
      body: {
        employee: s.emp['EMP-006']._id,
        leaveType: 'Casual Leave',
        startDate: `${JULY}-20`,
        endDate: `${JULY}-20`,
        status: 'approved', // must be ignored for pod leads
        reason: 'Personal work',
      },
    });
    expect(own.status).toBe(201);
    expect(own.body.leave.status).toBe('pending');
    expect(own.body.leave.days).toBe(1);
    s.leadLeave = own.body.leave;

    const other = await api('post', '/api/leaves', {
      agent: s.lead.agent,
      body: { employee: s.emp['EMP-017']._id, leaveType: 'Casual Leave', startDate: `${JULY}-20`, endDate: `${JULY}-20` },
    });
    expect(other.status).toBe(403);
  });

  it('lets a pod lead raise roster suggestions for their pod only', async () => {
    const latest = await api('get', `/api/rosters/latest?month=${CUR}`, { agent: s.lead.agent });
    const rosterId = latest.body.roster._id;
    const own = await api('post', `/api/rosters/${rosterId}/suggestions`, {
      agent: s.lead.agent,
      body: { date: `${CUR}-21`, employee: s.emp['EMP-003']._id, type: 'swap', message: 'Swap Saturday with Riya on 26th.' },
    });
    expect(own.status).toBe(201);
    expect(own.body.suggestion.createdByName).toBe(s.lead.user.name);
    s.suggestionId = own.body.suggestion._id;

    const other = await api('post', `/api/rosters/${rosterId}/suggestions`, {
      agent: s.lead.agent,
      body: { date: `${CUR}-21`, employee: s.emp['EMP-017']._id, type: 'swap', message: 'Not my pod.' },
    });
    expect(other.status).toBe(403);

    const detail = await api('get', `/api/rosters/${rosterId}`, { agent: s.lead.agent });
    const mine = detail.body.suggestions.find((item) => String(item._id) === String(s.suggestionId));
    expect(mine).toBeTruthy();

    // Manager can review the suggestion.
    const review = await api('patch', `/api/suggestions/${s.suggestionId}`, {
      body: { status: 'accepted', reviewNote: 'Agreed for next draft.' },
    });
    expect(review.status).toBe(200);
    expect(review.body.suggestion.status).toBe('accepted');
  });
});

// ---------------------------------------------------------------------------
// Master data, allocation rules, audit trail
// ---------------------------------------------------------------------------
describe('Employees, pods, brands, processes and allocations', () => {
  it('creates, validates, updates and soft-deactivates an employee', async () => {
    const created = await api('post', '/api/employees', {
      body: {
        empId: 'emp-t1',
        name: 'Test Employee',
        email: 'Test.Employee@Pvn.Demo',
        designation: 'Associate – Client Operations',
        pod: s.podAlpha._id,
        skills: ['Customer Support', 'CRM'],
        weeklyOffDays: [0, 6],
        maxDailyWorkload: 6,
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.employee.empId).toBe('EMP-T1');
    expect(created.body.employee.email).toBe('test.employee@pvn.demo');
    expect(created.body.employee.skills).toEqual(['Customer Support', 'CRM']);
    s.testEmployee = created.body.employee;

    const duplicate = await api('post', '/api/employees', {
      body: { empId: 'EMP-T1', name: 'Dup', email: 'dup@pvn.demo', designation: 'X', pod: s.podAlpha._id },
    });
    expect(duplicate.status).toBe(409);

    const badWorkload = await api('post', '/api/employees', {
      body: { empId: 'EMP-T2', name: 'Bad', email: 'bad@pvn.demo', designation: 'X', maxDailyWorkload: 0 },
    });
    expect(badWorkload.status).toBe(400);
    expect(badWorkload.body.error).toContain('at least 1 unit');

    const badPod = await api('post', '/api/employees', {
      body: { empId: 'EMP-T3', name: 'Bad', email: 'bad2@pvn.demo', designation: 'X', pod: '507f1f77bcf86cd799439011' },
    });
    expect(badPod.status).toBe(400);
    expect(badPod.body.error).toContain('pod does not exist');

    const missing = await api('post', '/api/employees', { body: { empId: 'EMP-T4', name: 'Missing fields' } });
    expect(missing.status).toBe(400);

    const renamed = await api('patch', `/api/employees/${s.testEmployee._id}`, { body: { name: 'Test Employee Renamed', designation: 'Senior Associate' } });
    expect(renamed.status).toBe(200);
    expect(renamed.body.employee.name).toBe('Test Employee Renamed');

    const deactivated = await api('delete', `/api/employees/${s.testEmployee._id}`);
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.employee.status).toBe('inactive');

    // Soft delete keeps the record and blocks allocation.
    const stillThere = await api('get', `/api/employees/${s.testEmployee._id}`);
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.employee.status).toBe('inactive');

    const auditRow = await AuditLog.findOne({ action: 'employee.deactivate', entityId: s.testEmployee._id }).lean();
    expect(auditRow).toBeTruthy();
    expect(auditRow.actorName).toBe('Meera Raghavan');
  });

  it('rejects a duplicate employee e-mail and invalid employee id lookups', async () => {
    const res = await api('post', '/api/employees', {
      body: { empId: 'EMP-T9', name: 'Copycat', email: s.emp['EMP-001'].email, designation: 'X', pod: s.podAlpha._id },
    });
    expect(res.status).toBe(409);
    const missing = await api('get', '/api/employees/507f1f77bcf86cd799439011');
    expect(missing.status).toBe(404);
  });

  it('creates a pod, blocks duplicates and refuses to close a pod with active employees', async () => {
    const created = await api('post', '/api/pods', { body: { code: 'pod-test', name: 'Test Pod', focus: 'Quality assurance' } });
    expect(created.status).toBe(201);
    expect(created.body.pod.code).toBe('POD-TEST');
    s.testPod = created.body.pod;

    const dup = await api('post', '/api/pods', { body: { code: 'POD-TEST', name: 'Again' } });
    expect(dup.status).toBe(409);

    const blocked = await api('delete', `/api/pods/${s.podAlpha._id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('active employee');

    const ok = await api('delete', `/api/pods/${s.testPod._id}`);
    expect(ok.status).toBe(200);
    expect(ok.body.pod.status).toBe('inactive');
  });

  it('creates a brand and its processes with calendar and shift validation', async () => {
    const brandRes = await api('post', '/api/brands', {
      body: {
        code: 'b-test',
        name: 'Test Brand',
        resourceModel: 'single',
        operatingDays: [1, 2, 3, 4, 5],
        closedOnPublicHolidays: true,
        priority: 'standard',
      },
    });
    expect(brandRes.status).toBe(201);
    s.testBrand = brandRes.body.brand;
    expect(s.testBrand.code).toBe('B-TEST');

    const dup = await api('post', '/api/brands', { body: { code: 'B-TEST', name: 'Duplicate' } });
    expect(dup.status).toBe(409);

    const noDays = await api('post', '/api/brands', { body: { code: 'B-BAD', name: 'Bad', operatingDays: [] } });
    expect(noDays.status).toBe(400);
    expect(noDays.body.error).toContain('at least one operating day');

    const badModel = await api('post', '/api/brands', { body: { code: 'B-BAD', name: 'Bad', resourceModel: 'flexible' } });
    expect(badModel.status).toBe(400);

    const noBrand = await api('post', '/api/processes', { body: { code: 'CS', name: 'Orphan' } });
    expect(noBrand.status).toBe(400);

    const badShift = await api('post', '/api/processes', {
      body: { brand: s.testBrand._id, code: 'CS', name: 'Support', shiftStart: '09:00' },
    });
    expect(badShift.status).toBe(400);
    expect(badShift.body.error).toContain('both shift start and shift end');

    const reversed = await api('post', '/api/processes', {
      body: { brand: s.testBrand._id, code: 'CS', name: 'Support', shiftStart: '17:00', shiftEnd: '09:00' },
    });
    expect(reversed.status).toBe(400);

    const processRes = await api('post', '/api/processes', {
      body: {
        brand: s.testBrand._id,
        code: 'cs',
        name: 'Customer Support',
        operatingDays: [1, 2, 3, 4, 5],
        closedOnPublicHolidays: true,
        minStaffing: 1,
        workloadUnits: 4,
        skillsRequired: ['Customer Support'],
        shiftStart: '09:00',
        shiftEnd: '17:00',
      },
    });
    expect(processRes.status).toBe(201);
    expect(processRes.body.process.code).toBe('CS');
    s.testProcess = processRes.body.process;

    const dupProcess = await api('post', '/api/processes', {
      body: { brand: s.testBrand._id, code: 'CS', name: 'Duplicate' },
    });
    expect(dupProcess.status).toBe(409);

    const brandDetail = await api('get', `/api/brands/${s.testBrand._id}`);
    expect(brandDetail.status).toBe(200);
    expect(brandDetail.body.brand.processCount).toBe(1);
    expect(brandDetail.body.brand.processes[0].code).toBe('CS');
    expect(brandDetail.body.brand.calendarLabel).toContain('Mon, Tue, Wed, Thu, Fri');
  });

  it('validates allocations against brand/process relationships, duplicates and capacity', async () => {
    const safCs = s.processes['B-SAF:CS'];
    const safAcc = s.processes['B-SAF:ACC'];

    const mismatch = await api('post', '/api/allocations', {
      body: { employee: s.emp['EMP-001']._id, process: safCs._id, brand: s.brands['B-KUM']._id },
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error).toContain('belongs to');

    const duplicate = await api('post', '/api/allocations', { body: { employee: s.emp['EMP-001']._id, process: safCs._id } });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toContain('already allocated');

    const overCapacity = await api('post', '/api/allocations', { body: { employee: s.emp['EMP-002']._id, process: safAcc._id, workloadUnits: 12 } });
    expect(overCapacity.status).toBe(400);
    expect(overCapacity.body.error).toContain('daily capacity is 8 units');

    const inactive = await api('post', '/api/allocations', { body: { employee: s.testEmployee._id, process: safCs._id } });
    expect(inactive.status).toBe(400);
    expect(inactive.body.error).toContain('Inactive employees');

    const missing = await api('post', '/api/allocations', { body: { employee: s.emp['EMP-001']._id } });
    expect(missing.status).toBe(400);
  });

  it('creates, lists and removes an allocation, syncing employee brands/processes and audit log', async () => {
    const lead = s.emp['EMP-016']; // Bravo pod lead, intentionally unallocated in the seed
    const created = await api('post', '/api/allocations', {
      body: { employee: lead._id, process: s.testProcess._id, isPrimary: true, note: 'Temporary support' },
    });
    expect(created.status).toBe(201);
    expect(created.body.allocation.brand).toBe(String(s.testBrand._id));
    expect(created.body.allocation.workloadUnits).toBe(4);
    s.testAllocation = created.body.allocation;

    const employee = (await api('get', `/api/employees/${lead._id}`)).body;
    expect(employee.employee.brands.map((brand) => brand.code)).toContain('B-TEST');
    expect(employee.allocations.some((allocation) => String(allocation._id) === String(s.testAllocation._id))).toBe(true);

    const list = await api('get', `/api/allocations?employee=${lead._id}`);
    expect(list.body.allocations).toHaveLength(1);

    const updated = await api('patch', `/api/allocations/${s.testAllocation._id}`, { body: { workloadUnits: 2, note: 'Half day support' } });
    expect(updated.status).toBe(200);
    expect(updated.body.allocation.workloadUnits).toBe(2);

    const removed = await api('delete', `/api/allocations/${s.testAllocation._id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    const after = await api('get', `/api/allocations?employee=${lead._id}`);
    expect(after.body.allocations).toHaveLength(0);
    const employeeAfter = (await api('get', `/api/employees/${lead._id}`)).body;
    expect(employeeAfter.employee.brands.map((brand) => brand.code)).not.toContain('B-TEST');

    const logs = await AuditLog.find({ entityId: s.testAllocation._id }).lean();
    expect(logs.map((log) => log.action).sort()).toEqual(['allocation.create', 'allocation.remove', 'allocation.update']);
  });

  it('updates the brand calendar with validation and revalidates open rosters', async () => {
    const bad = await api('patch', `/api/brands/${s.testBrand._id}`, { body: { operatingDays: [] } });
    expect(bad.status).toBe(400);
    const ok = await api('patch', `/api/brands/${s.testBrand._id}`, {
      body: { operatingDays: [1, 2, 3, 4, 5, 6], closedOnPublicHolidays: false },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.brand.operatingDays).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ok.body.revalidation.length).toBeGreaterThan(0);
  });

  it('deactivates the test brand so it no longer counts as active', async () => {
    const res = await api('delete', `/api/brands/${s.testBrand._id}`);
    expect(res.status).toBe(200);
    expect(res.body.brand.status).toBe('inactive');
    const brands = (await api('get', '/api/brands?status=active')).body.brands;
    expect(brands.map((brand) => brand.code)).not.toContain('B-TEST');
    expect(brands).toHaveLength(18);
  });
});

// ---------------------------------------------------------------------------
// Roster lifecycle, manual edits, publish immutability
// ---------------------------------------------------------------------------
describe('Roster generation, manual edits and immutable publishing', () => {
  it('generates a validated roster with full coverage for a fresh month', async () => {
    const roster = await generateRoster(JUNE);
    s.juneRoster = roster;
    expect(roster.status).toBe('validated');
    expect(roster.version).toBe(1);
    expect(roster.month).toBe(JUNE);
    expect(roster.summary.employees).toBe(32);
    expect(roster.summary.critical).toBe(0);
    expect(roster.summary.warnings).toBe(0);
    expect(roster.summary.coveragePct).toBe(100);
    expect(roster.summary.requiredShifts).toBeGreaterThan(0);
    expect(roster.summary.filledShifts).toBe(roster.summary.requiredShifts);

    const detail = await rosterDetail(roster._id);
    // Every active employee has at least one row per day: 32 people x 30 days = 960 employee-days.
    // A day may hold several working rows when one person covers multiple processes, and each
    // non-working day is stored once as a status row.
    const employeeDays = new Set(detail.entries.map((entry) => `${entry.employee._id}|${entry.date}`));
    expect(employeeDays.size).toBe(960);
    const working = detail.entries.filter((entry) => entry.status === 'working');
    expect(working).toHaveLength(roster.summary.requiredShifts);
    expect(roster.summary.assignments).toBe(working.length);
    const perEmployeeDay = new Map();
    for (const entry of detail.entries) {
      const key = `${entry.employee._id}|${entry.date}`;
      perEmployeeDay.set(key, (perEmployeeDay.get(key) || 0) + 1);
    }
    // Same process is never assigned twice to one person on one day.
    const slots = new Set(working.map((entry) => `${entry.employee._id}|${entry.date}|${entry.process._id}`));
    expect(slots.size).toBe(working.length);
    expect([...perEmployeeDay.values()].every((count) => count >= 1)).toBe(true);
    const nonWorking = detail.entries.filter((entry) => entry.status !== 'working');
    const workingDays = new Set(working.map((entry) => `${entry.employee._id}|${entry.date}`));
    expect(nonWorking).toHaveLength(960 - workingDays.size);
    expect(nonWorking.every((entry) => entry.process === null && entry.workloadUnits === 0)).toBe(true);
    // No employee over capacity.
    const units = new Map();
    for (const entry of working) {
      const key = `${entry.employee._id}|${entry.date}`;
      units.set(key, (units.get(key) || 0) + entry.workloadUnits);
    }
    for (const [key, total] of units) {
      const empId = key.split('|')[0];
      const employee = detail.entries.find((entry) => String(entry.employee._id) === empId).employee;
      const max = empId === String(s.emp['EMP-003']._id) ? 12 : 8;
      expect(total, `${employee.name} on ${key.split('|')[1]}`).toBeLessThanOrEqual(max);
    }
  });

  it('blocks invalid manual assignments with clear explanations', async () => {
    const roster = s.juneRoster;
    const unallocated = await api('post', `/api/rosters/${roster._id}/entries`, {
      body: { date: `${JUNE}-01`, employee: s.emp['EMP-016']._id, status: 'working', process: s.processes['B-SAF:CS']._id },
    });
    expect(unallocated.status).toBe(409);
    expect(unallocated.body.error).toContain('no active allocation');

    const outside = await api('post', `/api/rosters/${roster._id}/entries`, {
      body: { date: '2027-07-01', employee: s.emp['EMP-001']._id, status: 'weekly_off' },
    });
    expect(outside.status).toBe(400);
    expect(outside.body.error).toContain(JUNE);

    const fakeLeave = await api('post', `/api/rosters/${roster._id}/entries`, {
      body: { date: `${JUNE}-01`, employee: s.emp['EMP-001']._id, status: 'leave' },
    });
    expect(fakeLeave.status).toBe(400);
    expect(fakeLeave.body.error).toContain('Leave Management');

    const inactiveEntry = await api('post', `/api/rosters/${roster._id}/entries`, {
      body: { date: `${JUNE}-01`, employee: s.emp['EMP-033']._id, status: 'unassigned' },
    });
    expect(inactiveEntry.status).toBe(400);
    expect(inactiveEntry.body.error).toContain('inactive');
  });

  it('revalidates after a manual edit and restores a clean roster through the API', async () => {
    const roster = s.juneRoster;
    const empId = s.emp['EMP-001']._id;
    const date = `${JUNE}-01`;
    const before = await rosterDetail(roster._id);
    const own = before.entries.filter((entry) => String(entry.employee._id) === empId && entry.date === date);
    expect(own).toHaveLength(2);
    expect(own.map((entry) => entry.process.code).sort()).toEqual(['ACC', 'CS']);

    // Remove the owner from a single-resource brand -> two critical coverage conflicts.
    const off = await api('post', `/api/rosters/${roster._id}/entries`, { body: { date, employee: empId, status: 'weekly_off', note: 'Manual test' } });
    expect(off.status).toBe(200);
    expect(off.body.critical).toBe(2);
    expect(off.body.warnings).toBe(0);
    expect(off.body.conflicts).toHaveLength(2);
    expect(off.body.conflicts.every((item) => item.type === 'no_coverage')).toBe(true);
    expect(off.body.conflicts[0].message).toContain('No coverage for');
    expect(off.body.conflicts[0].severity).toBe('critical');

    // Restore one process at a time; coverage is only complete when both are staffed.
    const first = await api('post', `/api/rosters/${roster._id}/entries`, {
      body: { date, employee: empId, status: 'working', process: s.processes['B-SAF:CS']._id },
    });
    expect(first.status).toBe(200);
    expect(first.body.critical).toBe(1);
    const second = await api('post', `/api/rosters/${roster._id}/entries`, {
      body: { date, employee: empId, status: 'working', process: s.processes['B-SAF:ACC']._id },
    });
    expect(second.status).toBe(200);
    expect(second.body.critical).toBe(0);
    expect(second.body.coverage.pct).toBe(100);

    const after = await rosterDetail(roster._id);
    expect(after.roster.summary.critical).toBe(0);
    const restored = after.entries.filter((entry) => String(entry.employee._id) === empId && entry.date === date);
    expect(restored).toHaveLength(2);
    expect(restored.every((entry) => entry.status === 'working' && entry.source === 'manual' && entry.note === '')).toBe(true);

    const changes = await AuditLog.countDocuments({ action: 'roster.entry.change', roster: roster._id });
    expect(changes).toBe(3);
  });

  it('deleting a working entry falls back to an unassigned row and flags the gap', async () => {
    const detail = await rosterDetail(s.juneRoster._id);
    const target = detail.entries.find(
      (entry) => entry.status === 'working' && String(entry.employee._id) === String(s.emp['EMP-007']._id) && entry.date === `${JUNE}-02`
    );
    expect(target).toBeTruthy();
    const res = await api('delete', `/api/rosters/${s.juneRoster._id}/entries/${target._id}`);
    expect(res.status).toBe(200);
    expect(res.body.critical).toBe(1);
    expect(res.body.coverage.pct).toBeLessThan(100);

    const rows = (await rosterDetail(s.juneRoster._id)).entries.filter(
      (entry) => String(entry.employee._id) === String(s.emp['EMP-007']._id) && entry.date === `${JUNE}-02`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('unassigned');
    expect(rows[0].source).toBe('manual');

    // Put the shift back so the roster is publishable again.
    const restored = await api('post', `/api/rosters/${s.juneRoster._id}/entries`, {
      body: { date: `${JUNE}-02`, employee: s.emp['EMP-007']._id, status: 'working', process: s.processes['B-CHA:CS']._id },
    });
    expect(restored.status).toBe(200);
    expect(restored.body.critical).toBe(0);
  });

  it('publishes a validated roster, archives older published versions and becomes immutable', async () => {
    const published = await api('post', `/api/rosters/${s.juneRoster._id}/publish`);
    expect(published.status).toBe(200);
    expect(published.body.roster.status).toBe('published');
    expect(published.body.alreadyPublished).toBe(false);
    expect(published.body.roster.publishedAt).toBeTruthy();

    const again = await api('post', `/api/rosters/${s.juneRoster._id}/publish`);
    expect(again.status).toBe(200);
    expect(again.body.alreadyPublished).toBe(true);

    const detail = await rosterDetail(s.juneRoster._id);
    const workingEntry = detail.entries.find((entry) => entry.status === 'working');

    const edit = await api('post', `/api/rosters/${s.juneRoster._id}/entries`, {
      body: { date: workingEntry.date, employee: workingEntry.employee._id, status: 'weekly_off' },
    });
    expect(edit.status).toBe(409);
    expect(edit.body.error).toContain('immutable');

    const remove = await api('delete', `/api/rosters/${s.juneRoster._id}/entries/${workingEntry._id}`);
    expect(remove.status).toBe(409);

    const publishAudit = await AuditLog.findOne({ action: 'roster.publish', entityId: s.juneRoster._id }).lean();
    expect(publishAudit).toBeTruthy();

    // The published roster is still complete and untouched: every one of the 960 employee-days is present.
    const entries = await RosterEntry.find({ roster: s.juneRoster._id }).lean();
    expect(new Set(entries.map((entry) => `${entry.employee}|${entry.date}`)).size).toBe(960);
    expect(entries).toHaveLength(detail.entries.length);
  });

  it('refuses to publish while critical conflicts exist and regenerates a replacement draft instead', async () => {
    const v2 = await generateRoster(JUNE);
    expect(v2.version).toBe(2);
    expect(v2.status).toBe('validated');

    // Breaking coverage on the new draft blocks publishing.
    const breakIt = await api('post', `/api/rosters/${v2._id}/entries`, {
      body: { date: `${JUNE}-03`, employee: s.emp['EMP-001']._id, status: 'weekly_off' },
    });
    expect(breakIt.status).toBe(200);
    expect(breakIt.body.critical).toBe(2);

    const blocked = await api('post', `/api/rosters/${v2._id}/publish`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('2 critical conflict(s)');
    expect(blocked.body.details.conflicts).toHaveLength(2);
    expect((await Roster.findById(v2._id).lean()).status).toBe('validated');

    // Regenerating replaces the open draft with a new version; the published v1 is untouched.
    const v3 = await generateRoster(JUNE);
    expect(v3.version).toBe(3);
    expect(v3._id).not.toBe(v2._id);
    expect(v3.summary.critical).toBe(0);
    expect(await Roster.findById(v2._id).lean()).toBeNull();
    expect((await Roster.findById(s.juneRoster._id).lean()).status).toBe('published');

    const published = await api('post', `/api/rosters/${v3._id}/publish`);
    expect(published.status).toBe(200);
    expect(published.body.roster.status).toBe('published');

    const versions = (await api('get', `/api/rosters?month=${JUNE}`)).body.rosters;
    const statusByVersion = Object.fromEntries(versions.map((roster) => [roster.version, roster.status]));
    expect(statusByVersion).toEqual({ 3: 'published', 1: 'archived' });
    s.junePublished = v3;

    // The pod lead view of the published roster only contains Alpha employees (7 x 30 = 210 employee-days).
    const leadView = await rosterDetail(v3._id, s.lead.agent);
    expect(leadView.entries.length).toBeGreaterThanOrEqual(210);
    expect(new Set(leadView.entries.map((entry) => `${entry.employee._id}|${entry.date}`)).size).toBe(210);
    expect(leadView.entries.every((entry) => entry.employee.pod === String(s.podAlpha._id))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Leave workflow, impact preview, comp-offs
// ---------------------------------------------------------------------------
describe('Leave management and impact preview', () => {
  beforeAll(async () => {
    s.julyRoster = await generateRoster(JULY);
    expect(s.julyRoster.status).toBe('validated');
    expect(s.julyRoster.summary.critical).toBe(0);
    s.julyWorkDay = nthWeekday(JULY, 1, 1); // first Monday of July 2027
    s.julySunday = nthWeekday(JULY, 0, 1); // first Sunday of July 2027
  });

  it('previews the impact of leave for a single-resource owner before approval', async () => {
    const leave = await api('post', '/api/leaves', {
      agent: s.lead.agent,
      body: {
        employee: s.emp['EMP-002']._id,
        leaveType: 'Casual Leave',
        startDate: s.julyWorkDay,
        endDate: s.julyWorkDay,
        reason: 'Family wedding',
        status: 'approved',
      },
    });
    expect(leave.status).toBe(201);
    expect(leave.body.leave.status).toBe('pending');
    expect(leave.body.leave.days).toBe(1);
    s.riyaLeave = leave.body.leave;

    const impact = await api('get', `/api/leaves/${s.riyaLeave._id}/impact`, { agent: s.lead.agent });
    expect(impact.status).toBe(200);
    expect(impact.body.impact.assignments).toBe(2); // CS + Retention owner
    expect(impact.body.impact.gapsCreated).toBe(2);
    expect(impact.body.impact.affectedDates).toEqual([s.julyWorkDay]);
    expect(impact.body.impact.affectedProcesses).toHaveLength(2);
    expect(impact.body.impact.rosters[0].rosterId).toBe(String(s.julyRoster._id));
    expect(impact.body.impact.rosters[0].status).toBe('validated');
    expect(impact.body.impact.summary).toContain('2 scheduled shift(s)');
    expect(impact.body.impact.summary).toContain('2 coverage gap(s) would be created');
    expect(impact.body.impact.backups.length).toBeGreaterThan(0);
    expect(impact.body.impact.backups[0].candidates.length).toBeGreaterThan(0);

    // The July roster is untouched by the preview.
    const roster = await Roster.findById(s.julyRoster._id).lean();
    expect(roster.summary.critical).toBe(0);
  });

  it('prevents overlapping leave requests and duplicate approval', async () => {
    const overlap = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-002']._id, leaveType: 'Sick Leave', startDate: s.julyWorkDay, endDate: s.julyWorkDay },
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error).toContain('already has pending leave overlapping');
  });

  it('approving leave applies the impact and flags the affected roster with critical conflicts', async () => {
    const approved = await api('post', `/api/leaves/${s.riyaLeave._id}/approve`, { body: { note: 'Approved, backup needed' } });
    expect(approved.status).toBe(200);
    expect(approved.body.leave.status).toBe('approved');
    expect(approved.body.leave.decidedBy).toBe(String(s.manager.user.id));
    expect(approved.body.leave.decisionNote).toBe('Approved, backup needed');
    expect(approved.body.impact.gapsCreated).toBe(2);

    const conflictTypes = approved.body.conflicts.map((item) => item.type).sort();
    expect(conflictTypes).toEqual(['leave_conflict', 'no_coverage', 'no_coverage']);
    expect(approved.body.conflicts.every((item) => item.date === s.julyWorkDay || item.message.includes(s.julyWorkDay))).toBe(true);

    const detail = await rosterDetail(s.julyRoster._id);
    expect(detail.roster.summary.critical).toBe(3);
    expect(detail.roster.summary.coveragePct).toBeLessThan(100);
    const open = detail.conflicts.filter((item) => item.status === 'open');
    const leaves = open.filter((item) => item.type === 'leave_conflict');
    expect(leaves).toHaveLength(1);
    expect(leaves[0].employee.empId).toBe('EMP-002');
    expect(leaves[0].explanation).toContain('Approved leave');
    expect(leaves[0].date).toBe(s.julyWorkDay);
    const gaps = open.filter((item) => item.type === 'no_coverage');
    expect(gaps.map((item) => item.process.code).sort()).toEqual(['CS', 'RET']);
    expect(gaps.every((item) => item.suggestion.includes('No allocated backup'))).toBe(true);

    const again = await api('post', `/api/leaves/${s.riyaLeave._id}/approve`, { body: {} });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('already approved');
  });

  it('supports rejecting and cancelling requests with audit entries', async () => {
    const pending = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-016']._id, leaveType: 'Earned Leave', startDate: `${JULY}-12`, endDate: `${JULY}-13`, reason: 'Travel' },
    });
    expect(pending.status).toBe(201);
    expect(pending.body.leave.status).toBe('pending');
    expect(pending.body.leave.days).toBe(2);

    const rejected = await api('post', `/api/leaves/${pending.body.leave._id}/reject`, { body: { note: 'Month-end close' } });
    expect(rejected.status).toBe(200);
    expect(rejected.body.leave.status).toBe('rejected');
    const cannotApprove = await api('post', `/api/leaves/${pending.body.leave._id}/approve`, { body: {} });
    expect(cannotApprove.status).toBe(409);
    expect(cannotApprove.body.error).toContain('Rejected leave');

    const toCancel = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-016']._id, leaveType: 'Casual Leave', startDate: `${JULY}-14`, endDate: `${JULY}-14` },
    });
    const cancelled = await api('post', `/api/leaves/${toCancel.body.leave._id}/cancel`, { body: { note: 'Plan changed' } });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.leave.status).toBe('cancelled');
    const cancelAudit = await AuditLog.findOne({ action: 'leave.cancel', entityId: toCancel.body.leave._id }).lean();
    expect(cancelAudit).toBeTruthy();
  });

  it('validates date ranges and unknown employees', async () => {
    const reversed = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-004']._id, leaveType: 'Casual Leave', startDate: `${JULY}-10`, endDate: `${JULY}-09` },
    });
    expect(reversed.status).toBe(400);
    const badDate = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-004']._id, leaveType: 'Casual Leave', startDate: '10-07-2027', endDate: `${JULY}-10` },
    });
    expect(badDate.status).toBe(400);
    const unknown = await api('post', '/api/leaves', {
      body: { employee: '507f1f77bcf86cd799439011', leaveType: 'Casual Leave', startDate: `${JULY}-10`, endDate: `${JULY}-10` },
    });
    expect(unknown.status).toBe(400);
    const inactive = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-033']._id, leaveType: 'Casual Leave', startDate: `${JULY}-10`, endDate: `${JULY}-10` },
    });
    expect(inactive.status).toBe(400);
  });

  it('enforces comp-off balances when requesting and approving Comp Off leave', async () => {
    // EMP-002 has no comp-off balance.
    const noBalance = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-002']._id, leaveType: 'Comp Off', startDate: s.julySunday, endDate: s.julySunday },
    });
    expect(noBalance.status).toBe(409);
    expect(noBalance.body.error).toContain('no available comp-off balance');

    // EMP-032 has one available comp-off (seeded).
    const compOff = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-032']._id, leaveType: 'Comp Off', startDate: s.julySunday, endDate: s.julySunday, reason: 'Sunday coverage' },
    });
    expect(compOff.status).toBe(201);
    const before = (await api('get', `/api/leaves/comp-offs?employee=${s.emp['EMP-032']._id}`)).body.compOffs;
    expect(before.filter((row) => row.status === 'available')).toHaveLength(1);

    const approved = await api('post', `/api/leaves/${compOff.body.leave._id}/approve`, { body: { note: 'Comp-off approved' } });
    expect(approved.status).toBe(200);
    expect(approved.body.leave.status).toBe('approved');
    // A comp-off on a rest day removes no working shifts.
    expect(approved.body.impact.assignments).toBe(0);
    expect(approved.body.conflicts).toEqual([]);

    const after = (await api('get', `/api/leaves/comp-offs?employee=${s.emp['EMP-032']._id}`)).body.compOffs;
    expect(after.filter((row) => row.status === 'available')).toHaveLength(0);
    const used = after.find((row) => row.status === 'used');
    expect(String(used.leaveRequest)).toBe(String(compOff.body.leave._id));
    expect(used.usedOn).toBe(s.julySunday);

    // Balance is now zero: a second request is rejected up front.
    const nextSunday = nthWeekday(JULY, 0, 2);
    const second = await api('post', '/api/leaves', {
      body: { employee: s.emp['EMP-032']._id, leaveType: 'Comp Off', startDate: nextSunday, endDate: nextSunday },
    });
    expect(second.status).toBe(409);

    // Comp-off ledger can be topped up by a manager.
    const topUp = await api('post', '/api/leaves/comp-offs', {
      body: { employee: s.emp['EMP-032']._id, earnedOn: `${JULY}-11`, days: 1, note: 'Weekend NDR coverage' },
    });
    expect(topUp.status).toBe(201);
    expect(topUp.body.compOff.status).toBe('available');
  });

  it('cancelling approved Comp Off leave returns the comp-off to the balance', async () => {
    const compOffs = (await api('get', `/api/leaves/comp-offs?employee=${s.emp['EMP-032']._id}`)).body.compOffs;
    const consumed = compOffs.find((row) => row.status === 'used' && row.leaveRequest);
    const leaveId = consumed.leaveRequest;
    const cancelled = await api('post', `/api/leaves/${leaveId}/cancel`, { body: { note: 'Changed plans' } });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.leave.status).toBe('cancelled');
    const refreshed = (await api('get', `/api/leaves/comp-offs?employee=${s.emp['EMP-032']._id}`)).body.compOffs;
    const returned = refreshed.find((row) => String(row._id) === String(consumed._id));
    expect(returned.status).toBe('available');
    expect(returned.leaveRequest).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Scenario simulator (Scenario 7): non-mutation, before/after, apply, discard
// ---------------------------------------------------------------------------
describe('Scenario simulator: what-if without mutating real data', () => {
  beforeAll(async () => {
    s.augRoster = await generateRoster(AUGUST);
    expect(s.augRoster.status).toBe('validated');
    expect(s.augRoster.summary.critical).toBe(0);
    expect(s.augRoster.summary.coveragePct).toBe(100);
    s.augDate = nthWeekday(AUGUST, 2, 2); // second Tuesday of August 2027 (2027-08-10)
    s.augNextDay = nthWeekday(AUGUST, 3, 2); // following Wednesday
    s.augEntryCount = await RosterEntry.countDocuments({ roster: s.augRoster._id });
    expect(s.augRoster.summary.assignments).toBeGreaterThan(0);
    // 32 active employees x 31 days = 992 employee-days are always represented after a rebuild.
    expect(s.augEntryCount).toBeGreaterThanOrEqual(992);
  });

  async function snapshot(rosterId) {
    const [entries, roster, leaves, pooja, rituals] = await Promise.all([
      RosterEntry.find({ roster: rosterId }).sort({ date: 1, employee: 1, process: 1, status: 1 }).lean(),
      Roster.findById(rosterId).lean(),
      LeaveRequest.find({}).sort({ _id: 1 }).lean(),
      Employee.findById(s.emp['EMP-005']._id).lean(),
      Employee.findById(s.emp['EMP-017']._id).lean(),
    ]);
    return {
      entries: JSON.stringify(entries),
      roster: { status: roster.status, version: roster.version, summary: JSON.stringify(roster.summary), updatedAt: String(roster.updatedAt) },
      leaves: JSON.stringify(leaves),
      pooja: JSON.stringify(pooja),
      rituals: JSON.stringify(rituals),
    };
  }

  it('simulates a leave request for a single-resource owner and reports before/after impact', async () => {
    const res = await api('post', '/api/simulations', {
      body: {
        rosterId: s.augRoster._id,
        name: 'What if Pooja takes leave',
        description: 'Owner of Pagdi & Co unavailable for one day.',
        change: {
          type: 'leave_request',
          params: { employeeId: s.emp['EMP-005']._id, startDate: s.augDate, endDate: s.augDate, leaveType: 'Casual Leave' },
        },
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    s.simGap = res.body.scenario;
    const result = res.body.result;
    expect(result.change.type).toBe('leave_request');
    expect(result.change.label).toBe('Additional leave');
    expect(result.base.rosterId).toBe(String(s.augRoster._id));
    expect(result.impact).toMatchObject({
      assignmentsRemoved: 2, // CS + NDR on Pagdi & Co
      assignmentsAdded: 0,
      gapsBefore: 0,
      gapsAfter: 2,
      newCritical: 2,
      coveragePctBefore: 100,
    });
    expect(result.impact.coveragePctAfter).toBeLessThan(100);
    expect(result.diff.removed).toHaveLength(2);
    expect(result.diff.removed.every((entry) => entry.employee === String(s.emp['EMP-005']._id) && entry.date === s.augDate)).toBe(true);
    expect(result.diff.newConflicts.map((item) => item.type)).toEqual(['no_coverage', 'no_coverage']);
    expect(result.diff.unsatisfied).toHaveLength(2);
    // 32 active employees x 31 days = 992 employee-days; two working rows became one leave row.
    expect(new Set(result.entries.map((entry) => `${entry.employee}|${entry.date}`)).size).toBe(992);
    expect(result.entries).toHaveLength(s.augEntryCount - 1);
    const poojaDay = result.entries.find((entry) => entry.employee === String(s.emp['EMP-005']._id) && entry.date === s.augDate);
    expect(poojaDay.status).toBe('leave');
    expect(poojaDay.note).toContain('Casual Leave');
    expect(result.entries.filter((entry) => entry.employee === String(s.emp['EMP-005']._id) && entry.date === s.augDate)).toHaveLength(1);
    expect(result.affected.employees.map((item) => item.empId)).toContain('EMP-005');
    expect(result.recommendations).toHaveLength(2);
    expect(result.recommendations.every((item) => item.type === 'allocate' && item.candidates.length > 0)).toBe(true);
    expect(result.recommendations[0].title).toContain('Add a backup resource for');
    expect(result.summary).toContain('2 assignment(s) removed, 0 added');
    expect(result.summary).toContain('2 new critical conflict(s)');
  });

  it('does not mutate the roster, entries, leave data or employee records during simulation', async () => {
    const snap = await snapshot(s.augRoster._id);
    expect(snap.roster.status).toBe('validated');
    expect(snap.leaves).not.toContain('Simulated Leave');
    expect(JSON.parse(snap.pooja).maxDailyWorkload).toBe(8);

    // Run another simulation against the same roster and confirm nothing changed.
    await api('post', '/api/simulations', {
      body: {
        rosterId: s.augRoster._id,
        change: { type: 'employee_unavailable', params: { employeeId: s.emp['EMP-005']._id, startDate: s.augDate, endDate: s.augDate } },
      },
    });
    const after = await snapshot(s.augRoster._id);
    expect(after).toEqual(snap);
    const stored = await ScenarioSimulation.findById(s.simGap.id).lean();
    expect(stored.status).toBe('simulated');
  });

  it('shows a shared process absorbing an absence with zero coverage loss and no new conflicts', async () => {
    // Priya (Nimbu & Co CS) unavailable on Tuesday + Wednesday; Neha shares the same process.
    const start = s.augDate;
    const end = s.augNextDay;
    const res = await api('post', '/api/simulations', {
      body: {
        rosterId: s.augRoster._id,
        name: 'Priya unavailable midweek',
        change: { type: 'employee_unavailable', params: { employeeId: s.emp['EMP-017']._id, startDate: start, endDate: end, reason: 'Training' } },
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const result = res.body.result;
    expect(result.impact.gapsAfter).toBe(0);
    expect(result.impact.coveragePctAfter).toBe(100);
    expect(result.impact.newCritical).toBe(0);
    expect(result.recommendations).toEqual([
      expect.objectContaining({ type: 'none', title: 'No additional coverage risk detected' }),
    ]);

    // Every simulated day has Priya as unavailable and only Neha covering the Nimbu CS queue.
    for (const date of [start, end]) {
      const priya = result.entries.find((entry) => entry.employee === String(s.emp['EMP-017']._id) && entry.date === date);
      expect(priya.status).toBe('leave');
      const nimbuCs = s.processes['B-NIM:CS'];
      const covering = result.entries.filter((entry) => entry.date === date && entry.status === 'working' && String(entry.process) === String(nimbuCs._id));
      expect(covering.map((entry) => entry.employee)).toEqual([String(s.emp['EMP-018']._id)]);
      const changed = result.diff.statusChanges.find((item) => item.employee === String(s.emp['EMP-017']._id) && item.date === date);
      expect(changed.to).toBe('leave');
    }
    const baseOutside = await RosterEntry.countDocuments({ roster: s.augRoster._id, date: { $nin: [start, end] } });
    expect(result.entries.filter((entry) => ![start, end].includes(entry.date))).toHaveLength(baseOutside);
    expect(new Set(result.entries.map((entry) => `${entry.employee}|${entry.date}`)).size).toBe(992);
  });

  it('lists scenarios without heavy payloads and returns full detail on demand', async () => {
    const list = await api('get', `/api/simulations?rosterId=${s.augRoster._id}`);
    expect(list.status).toBe(200);
    expect(list.body.scenarios.length).toBeGreaterThanOrEqual(3);
    const row = list.body.scenarios.find((item) => String(item._id) === String(s.simGap.id));
    expect(row.name).toBe('What if Pooja takes leave');
    expect(row.result.impact.gapsAfter).toBe(2);
    expect(row.result.entries).toBeUndefined();
    expect(row.result.coverage).toBeUndefined();

    const detail = await api('get', `/api/simulations/${s.simGap.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.scenario.result.entries).toHaveLength(s.augEntryCount - 1);
    expect(new Set(detail.body.scenario.result.entries.map((entry) => `${entry.employee}|${entry.date}`)).size).toBe(992);
    expect(detail.body.scenario.result.coverage.summary.gaps).toBe(2);
    expect(detail.body.scenario.result.recommendations.length).toBeGreaterThan(0);
  });

  it('validates simulation inputs', async () => {
    const noType = await api('post', '/api/simulations', {
      body: { rosterId: s.augRoster._id, change: { params: {} } },
    });
    expect(noType.status).toBe(400);
    const badType = await api('post', '/api/simulations', {
      body: { rosterId: s.augRoster._id, change: { type: 'teleport', params: {} } },
    });
    expect(badType.status).toBe(400);
    const badRange = await api('post', '/api/simulations', {
      body: {
        rosterId: s.augRoster._id,
        change: { type: 'leave_request', params: { employeeId: s.emp['EMP-005']._id, startDate: '2027-09-01', endDate: '2027-09-02' } },
      },
    });
    expect(badRange.status).toBe(400);
    expect(badRange.body.error).toContain('does not intersect');
    const missingRoster = await api('post', '/api/simulations', {
      body: { rosterId: '507f1f77bcf86cd799439011', change: { type: 'leave_request', params: {} } },
    });
    expect(missingRoster.status).toBe(404);
  });

  it('applies a simulation by persisting the change and creating a new validated draft version', async () => {
    const before = await snapshot(s.augRoster._id);
    const applied = await api('post', `/api/simulations/${s.simGap.id}/apply`, { body: {} });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.facts).toEqual(['Created approved Casual Leave for Pooja Bhatt (1 day(s)).']);
    expect(applied.body.roster.month).toBe(AUGUST);
    expect(applied.body.roster.version).toBe(2);
    expect(applied.body.roster.status).toBe('validated');
    expect(applied.body.roster.sourceSimulation).toBe(String(s.simGap.id));
    expect(applied.body.roster.notes).toContain('Created from simulation');
    expect(applied.body.roster.summary.critical).toBeGreaterThanOrEqual(2);
    expect(applied.body.coverage.gaps).toBe(2);
    s.appliedRoster = applied.body.roster;

    // Source data really changed in the database.
    const leave = await LeaveRequest.findOne({ employee: s.emp['EMP-005']._id, startDate: s.augDate, status: 'approved' }).lean();
    expect(leave).toBeTruthy();
    expect(leave.decisionNote).toBe(`Applied from simulation ${s.simGap.id}`);

    // Base draft archived, new draft built from the simulated entries.
    const base = await Roster.findById(s.augRoster._id).lean();
    expect(base.status).toBe('archived');
    expect(base.notes).toContain(`Superseded by applied simulation ${s.simGap.id}`);
    expect(JSON.stringify(base.summary)).toBe(JSON.parse(before.roster.summary) && before.roster.summary);
    const newEntries = await RosterEntry.find({ roster: s.appliedRoster._id }).lean();
    expect(newEntries).toHaveLength(s.augEntryCount - 1);
    expect(new Set(newEntries.map((entry) => `${entry.employee}|${entry.date}`)).size).toBe(992);
    expect(newEntries.every((entry) => entry.source === 'simulation')).toBe(true);
    const newBase = await Roster.findById(s.appliedRoster._id).lean();
    expect(String(newBase.sourceSimulation)).toBe(String(s.simGap.id));

    const stored = await ScenarioSimulation.findById(s.simGap.id).lean();
    expect(stored.status).toBe('applied');
    expect(String(stored.appliedRoster)).toBe(String(s.appliedRoster._id));

    const applyAudit = await AuditLog.findOne({ action: 'simulation.apply', entityId: s.simGap.id }).lean();
    expect(applyAudit).toBeTruthy();
    expect(applyAudit.roster).toBeTruthy();

    const again = await api('post', `/api/simulations/${s.simGap.id}/apply`, { body: {} });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('already been applied');

    const archivedBase = await api('post', '/api/simulations', {
      body: {
        rosterId: s.augRoster._id,
        change: { type: 'capacity_change', params: { employeeId: s.emp['EMP-003']._id, maxDailyWorkload: 8 } },
      },
    });
    expect(archivedBase.status).toBe(409);
    expect(archivedBase.body.error).toContain('Archived rosters cannot be simulated against');
  });

  it('applying a capacity simulation only happens on apply; discarding leaves source data intact', async () => {
    const res = await api('post', '/api/simulations', {
      body: {
        rosterId: s.appliedRoster._id,
        name: 'What if Mohit drops to 8 units',
        change: { type: 'capacity_change', params: { employeeId: s.emp['EMP-003']._id, maxDailyWorkload: 8 } },
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const sim = res.body.scenario;
    expect(res.body.result.impact.assignmentsRemoved).toBeGreaterThan(0);
    expect(res.body.result.impact.gapsAfter).toBeGreaterThan(0);
    expect(res.body.result.impact.newCritical).toBeGreaterThanOrEqual(1);
    expect(res.body.result.recommendations.length).toBeGreaterThan(0);

    // Still 12 units in the database until the simulation is applied.
    expect((await Employee.findById(s.emp['EMP-003']._id).lean()).maxDailyWorkload).toBe(12);

    const discarded = await api('post', `/api/simulations/${sim.id}/discard`, { body: {} });
    expect(discarded.status).toBe(200);
    expect(discarded.body.scenario.status).toBe('discarded');
    expect((await Employee.findById(s.emp['EMP-003']._id).lean()).maxDailyWorkload).toBe(12);

    const cannotApply = await api('post', `/api/simulations/${sim.id}/apply`, { body: {} });
    expect(cannotApply.status).toBe(409);
    expect(cannotApply.body.error).toContain('Discarded simulations');
    const cannotDiscard = await api('post', `/api/simulations/${sim.id}/discard`, { body: {} });
    expect(cannotDiscard.status).toBe(200); // discarding is idempotent for an already-discarded scenario

    // The target draft is untouched by the discarded simulation.
    const roster = await Roster.findById(s.appliedRoster._id).lean();
    expect(roster.status).toBe('validated');
    expect(roster.version).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Coverage, dashboard, reports, settings, holidays, availability
// ---------------------------------------------------------------------------
describe('Coverage, reports, settings and supporting modules', () => {
  it('returns dashboard statistics for a clean seeded month', async () => {
    const res = await api('get', `/api/dashboard?month=${CUR}&date=${CUR}-19`);
    expect(res.status).toBe(200);
    expect(res.body.scope).toMatchObject({ role: 'manager', month: CUR, date: `${CUR}-19` });
    const pendingLeaves = await LeaveRequest.countDocuments({ status: 'pending' });
    expect(res.body.stats).toMatchObject({
      activeEmployees: 32,
      activeBrands: 18,
      activePods: 4,
      activeProcesses: 36,
      pendingLeaveRequests: pendingLeaves,
      openCritical: 0,
      rosterPct: 100,
      rosterStatus: 'published',
      rosterVersion: 1,
    });
    expect(res.body.stats.compOffBalance).toBeGreaterThanOrEqual(1);
    expect(res.body.stats.requiredShifts).toBeGreaterThan(900);
    expect(res.body.stats.filledShifts).toBe(res.body.stats.requiredShifts);
    expect(res.body.coverage.days).toHaveLength(new Date(Date.UTC(Number(CUR.slice(0, 4)), Number(CUR.slice(5, 7)), 0)).getUTCDate());
    expect(res.body.workloadByPod).toHaveLength(4);
    expect(res.body.staffingByBrand).toHaveLength(18);
    expect(res.body.recentChanges.length).toBeGreaterThan(0);

    const leadDash = await api('get', `/api/dashboard?month=${CUR}&date=${CUR}-19`, { agent: s.lead.agent });
    expect(leadDash.status).toBe(200);
    expect(leadDash.body.scope.role).toBe('pod_lead');
    expect(leadDash.body.stats.activeEmployees).toBe(7);
    expect(leadDash.body.workloadByPod).toHaveLength(1);
    expect(leadDash.body.recentChanges).toEqual([]);
    // Pod-lead dashboard coverage must be scoped to the pod's processes, not organisation-wide.
    expect(leadDash.body.coverage.summary.processes).toBe(14);
    expect(leadDash.body.coverage.summary.pct).toBe(100);
    expect(leadDash.body.stats.requiredShifts).toBe(leadDash.body.stats.filledShifts);
    expect(leadDash.body.stats.coverageGaps).toBe(0);
    expect(leadDash.body.staffingByBrand).toHaveLength(leadDash.body.stats.activeBrands);
  });

  it('reports coverage, open conflicts and lets a manager acknowledge a conflict', async () => {
    const res = await api('get', `/api/coverage?month=${CUR}`);
    expect(res.status).toBe(200);
    expect(res.body.roster.status).toBe('published');
    expect(res.body.coverage.summary).toMatchObject({
      processes: 36,
      brands: 18,
      gaps: 0,
      understaffedDays: 0,
      noCoverageDays: 0,
    });
    expect(res.body.coverage.summary.pct).toBe(100);
    expect(res.body.coverage.summary.requiredShifts).toBe(res.body.coverage.summary.filledShifts);
    expect(res.body.coverage.days).toHaveLength(31);
    expect(res.body.coverage.processes.find((p) => p.brandCode === 'B-URB' && p.processCode === 'CS').required).toBeGreaterThan(31);
    expect(res.body.conflicts.length).toBeGreaterThan(0);
    expect(res.body.conflicts.every((item) => item.status === 'open')).toBe(true);
    expect(res.body.conflictSummary.critical).toBe(0);

    const target = res.body.conflicts[0];
    const ack = await api('patch', `/api/conflicts/${target._id}`, { body: { status: 'acknowledged' } });
    expect(ack.status).toBe(200);
    expect(ack.body.conflict.status).toBe('acknowledged');
    const after = await api('get', `/api/coverage?month=${CUR}`);
    expect(after.body.conflicts.length).toBe(res.body.conflicts.length - 1);
    const reopened = await api('patch', `/api/conflicts/${target._id}`, { body: { status: 'open' } });
    expect(reopened.body.conflict.status).toBe('open');
  });

  it('returns a report summary with coverage, utilisation, leave and versions', async () => {
    const res = await api('get', `/api/reports/summary?month=${JUNE}`);
    expect(res.status).toBe(200);
    expect(res.body.month).toBe(JUNE);
    expect(res.body.roster.version).toBe(3);
    expect(res.body.roster.status).toBe('published');
    expect(res.body.versions.length).toBe(2);
    expect(res.body.scope.label).toBe('Organisation report');
    // 33 seeded employees + 1 test employee created earlier (inactive, zero utilisation).
    expect(res.body.utilisation).toHaveLength(34);
    expect(res.body.utilisation.find((row) => row.empId === 'EMP-T1')).toMatchObject({ status: 'inactive', workingDays: 0 });
    expect(res.body.coverage.summary.pct).toBe(100);
    expect(res.body.entriesCount).toBe(await RosterEntry.countDocuments({ roster: s.junePublished._id }));
    const riya = res.body.utilisation.find((row) => row.empId === 'EMP-002');
    expect(riya.workingDays).toBeGreaterThan(20);
    expect(riya.brands).toContain('B-KUM');
    expect(riya.processes).toEqual(expect.arrayContaining(['CS', 'RET']));
    // No seeded or test leave falls inside June 2027; rows are still returned as an empty list.
    expect(res.body.leaves.total).toBe(0);
    expect(res.body.leaves.rows).toEqual([]);

    const bad = await api('get', '/api/reports/summary?month=June');
    expect(bad.status).toBe(400);
  });

  it('exports roster, coverage, leave and employee CSV files', async () => {
    const roster = await api('get', `/api/reports/export?type=roster&month=${JUNE}`);
    expect(roster.status).toBe(200);
    expect(roster.headers['content-type']).toContain('text/csv');
    expect(roster.headers['content-disposition']).toContain(`rostar-roster-june-2027.csv`);
    const rosterLines = roster.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(rosterLines[0]).toBe('"Date","Employee","Employee ID","Pod","Status","Brand","Process","Workload Units","Source","Note"');
    const juneEntryCount = await RosterEntry.countDocuments({ roster: s.junePublished._id });
    expect(rosterLines).toHaveLength(juneEntryCount + 1);
    expect(rosterLines.some((line) => line.includes('"EMP-001"') && line.includes('"B-SAF"') && line.includes('"CS"'))).toBe(true);

    const coverage = await api('get', `/api/reports/export?type=coverage&month=${CUR}`);
    expect(coverage.status).toBe(200);
    const coverageLines = coverage.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(coverageLines[0]).toBe('"Date","Brand","Process","Required","Assigned","Status"');
    expect(coverageLines[1]).toContain(CUR);
    expect(coverageLines.length).toBeGreaterThan(500);

    const leaves = await api('get', `/api/reports/export?type=leaves&month=${JULY}`);
    expect(leaves.status).toBe(200);
    expect(leaves.text).toContain('"Riya Sharma","EMP-002","Casual Leave"');

    const employees = await api('get', '/api/reports/export?type=employees');
    expect(employees.status).toBe(200);
    const employeeLines = employees.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(employeeLines[0]).toBe('"Employee ID","Name","Email","Designation","Pod","Status","Skills","Weekly Offs","Max Daily Units"');
    expect(employeeLines).toHaveLength(34 + 1); // 33 seeded + 1 test employee + header

    const missingMonth = await api('get', '/api/reports/export?type=roster');
    expect(missingMonth.status).toBe(400);
  });

  it('exposes an audit trail with filters for mutations and login events', async () => {
    const res = await api('get', '/api/reports/audit?limit=300');
    expect(res.status).toBe(200);
    expect(res.body.logs.length).toBeGreaterThan(30);
    const actions = new Set(res.body.logs.map((log) => log.action));
    for (const expected of ['roster.generate', 'roster.publish', 'roster.entry.change', 'leave.approve', 'simulation.apply', 'simulation.discard', 'employee.create', 'auth.login']) {
      expect(actions.has(expected), expected).toBe(true);
    }
    const sorted = [...res.body.logs].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    expect(res.body.logs.map((log) => log._id)).toEqual(sorted.map((log) => log._id));

    const filtered = await api('get', '/api/reports/audit?action=roster.publish&limit=50');
    expect(filtered.status).toBe(200);
    expect(filtered.body.logs.length).toBeGreaterThanOrEqual(1);
    expect(filtered.body.logs.every((log) => log.action.startsWith('roster.publish'))).toBe(true);
  });

  it('reads and validates operating rules, revalidating open rosters on change', async () => {
    const rules = await api('get', '/api/settings/rules');
    expect(rules.status).toBe(200);
    expect(rules.body.rules).toMatchObject({
      orgName: 'RoStar',
      defaultMaxDailyWorkload: 8,
      workdayUnits: 4,
      minWeeklyOffs: 1,
      maxConsecutiveWorkingDays: 6,
      blockPublishOnCritical: true,
      requireSkillMatch: true,
      allowMultipleProcessesPerDay: true,
      fairnessTolerancePct: 25,
    });

    const invalid = await api('put', '/api/settings/rules', { body: { defaultMaxDailyWorkload: 0 } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toContain('between 1 and 24');
    const invalidBlock = await api('put', '/api/settings/rules', { body: { minWeeklyOffs: 9 } });
    expect(invalidBlock.status).toBe(400);

    const updated = await api('put', '/api/settings/rules', { body: { fairnessTolerancePct: 30, blockPublishOnCritical: true } });
    expect(updated.status).toBe(200);
    expect(updated.body.rules.fairnessTolerancePct).toBe(30);
    expect(updated.body.revalidation.length).toBeGreaterThan(0);
    const auditRow = await AuditLog.findOne({ action: 'rules.update' }).sort({ createdAt: -1 }).lean();
    expect(auditRow.before.fairnessTolerancePct).toBe(25);
    expect(auditRow.after.fairnessTolerancePct).toBe(30);

    const reverted = await api('put', '/api/settings/rules', { body: { fairnessTolerancePct: 25 } });
    expect(reverted.body.rules.fairnessTolerancePct).toBe(25);
  });

  it('manages manager and pod-lead accounts securely', async () => {
    const users = await api('get', '/api/settings/users');
    expect(users.status).toBe(200);
    expect(users.body.users).toHaveLength(5);
    expect(users.body.users.some((user) => user.passwordHash)).toBe(false);
    const leads = users.body.users.filter((user) => user.role === 'pod_lead');
    expect(leads).toHaveLength(4);
    expect(leads.every((user) => user.pod && user.pod.code.startsWith('POD-'))).toBe(true);

    const created = await api('post', '/api/settings/users', {
      body: { name: 'Delta Lead Two', email: 'lead.delta2@pvn.demo', password: 'PodLead@123', role: 'pod_lead', pod: s.pods.find((pod) => pod.code === 'POD-DELTA')._id },
    });
    expect(created.status).toBe(201);
    expect(created.body.user.role).toBe('pod_lead');
    expect(created.body.user).not.toHaveProperty('passwordHash');
    s.newLead = created.body.user;

    const weak = await api('post', '/api/settings/users', {
      body: { name: 'Weak', email: 'weak@pvn.demo', password: 'short', role: 'pod_lead', pod: s.podAlpha._id },
    });
    expect(weak.status).toBe(400);
    const noPod = await api('post', '/api/settings/users', {
      body: { name: 'No Pod', email: 'nopod@pvn.demo', password: 'Password@123', role: 'pod_lead' },
    });
    expect(noPod.status).toBe(400);
    expect(noPod.body.error).toContain('linked to a pod');
    const badRole = await api('post', '/api/settings/users', {
      body: { name: 'Bad', email: 'badrole@pvn.demo', password: 'Password@123', role: 'admin' },
    });
    expect(badRole.status).toBe(400);
    const dup = await api('post', '/api/settings/users', {
      body: { name: 'Dup', email: 'lead.alpha@pvn.demo', password: 'Password@123', role: 'manager' },
    });
    expect(dup.status).toBe(409);

    // New account can sign in and is scoped to Delta.
    const deltaLead = await loginAs('lead.delta2@pvn.demo', 'PodLead@123');
    expect(deltaLead.user.role).toBe('pod_lead');
    expect(deltaLead.user.podName).toBe('Delta');
    const scoped = await api('get', '/api/employees', { agent: deltaLead.agent });
    expect(scoped.body.employees.every((employee) => employee.pod.code === 'POD-DELTA')).toBe(true);

    // Deactivating the account immediately invalidates its session and login.
    const off = await api('patch', `/api/settings/users/${s.newLead.id}`, { body: { active: false } });
    expect(off.status).toBe(200);
    expect(off.body.user.active).toBe(false);
    expect((await deltaLead.agent.get('/api/auth/me')).status).toBe(401);
    const retry = await request(app).post('/api/auth/login').send({ email: 'lead.delta2@pvn.demo', password: 'PodLead@123' });
    expect(retry.status).toBe(400);

    // Managers cannot lock themselves out.
    const selfOff = await api('patch', `/api/settings/users/${s.manager.user.id}`, { body: { active: false } });
    expect(selfOff.status).toBe(400);
  });

  it('creates, lists and removes public holidays with scope validation', async () => {
    const missing = await api('post', '/api/holidays', { body: { date: '2027-09-15' } });
    expect(missing.status).toBe(400);
    const badDate = await api('post', '/api/holidays', { body: { date: '15-09-2027', name: 'Bad' } });
    expect(badDate.status).toBe(400);
    const badScope = await api('post', '/api/holidays', { body: { date: '2027-09-15', name: 'Bad', scope: 'team' } });
    expect(badScope.status).toBe(400);
    const brandNeedsId = await api('post', '/api/holidays', { body: { date: '2027-09-15', name: 'Bad', scope: 'brand' } });
    expect(brandNeedsId.status).toBe(400);

    const created = await api('post', '/api/holidays', { body: { date: '2027-09-15', name: 'Founders Day', scope: 'global', note: 'Office closed' } });
    expect(created.status).toBe(201);
    expect(created.body.holiday.scope).toBe('global');
    const scoped = await api('post', '/api/holidays', {
      body: { date: '2027-09-16', name: 'Brand Inventory', scope: 'brand', brand: s.brands['B-URB']._id },
    });
    expect(scoped.status).toBe(201);

    const list = await api('get', '/api/holidays?month=2027-09');
    expect(list.status).toBe(200);
    expect(list.body.holidays.map((holiday) => holiday.name).sort()).toEqual(['Brand Inventory', 'Founders Day']);
    expect(list.body.holidays.find((holiday) => holiday.name === 'Brand Inventory').brand.code).toBe('B-URB');

    const removed = await api('delete', `/api/holidays/${created.body.holiday._id}`);
    expect(removed.status).toBe(200);
    expect((await api('get', '/api/holidays?month=2027-09')).body.holidays.map((holiday) => holiday.name)).toEqual(['Brand Inventory']);
    expect((await api('delete', `/api/holidays/${created.body.holiday._id}`)).status).toBe(404);
  });

  it('records and clears date-specific availability overrides', async () => {
    const employeeId = s.emp['EMP-024']._id;
    const set = await api('put', `/api/employees/${employeeId}/availability`, {
      body: { date: '2027-10-05', available: false, reason: 'Offsite training' },
    });
    expect(set.status).toBe(200);
    expect(set.body.availability).toHaveLength(1);
    expect(set.body.availability[0]).toMatchObject({ date: '2027-10-05', available: false, reason: 'Offsite training' });

    const list = await api('get', `/api/employees/${employeeId}/availability?month=2027-10`);
    expect(list.body.availability).toHaveLength(1);

    const bad = await api('put', `/api/employees/${employeeId}/availability`, { body: { date: 'tomorrow', available: false } });
    expect(bad.status).toBe(400);

    const cleared = await api('put', `/api/employees/${employeeId}/availability`, { body: { date: '2027-10-05', available: true } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.availability).toHaveLength(0);
    const logs = await AuditLog.find({ action: { $in: ['availability.set', 'availability.clear'] } }).lean();
    expect(logs.map((log) => log.action).sort()).toEqual(['availability.clear', 'availability.set']);
  });
});
