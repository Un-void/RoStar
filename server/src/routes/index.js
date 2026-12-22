const express = require('express');
const { requireAuth, requireManager } = require('../middleware/auth');
const { loginLimiter } = require('../middleware/rateLimit');
const auth = require('../controllers/auth.controller');
const dashboard = require('../controllers/dashboard.controller');
const employees = require('../controllers/employees.controller');
const pods = require('../controllers/pods.controller');
const brands = require('../controllers/brands.controller');
const processes = require('../controllers/processes.controller');
const allocations = require('../controllers/allocations.controller');
const leaves = require('../controllers/leaves.controller');
const holidays = require('../controllers/holidays.controller');
const rosters = require('../controllers/rosters.controller');
const coverage = require('../controllers/coverage.controller');
const simulations = require('../controllers/simulations.controller');
const reports = require('../controllers/reports.controller');
const settings = require('../controllers/settings.controller');

const router = express.Router();

router.get('/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// Authentication
router.post('/auth/login', loginLimiter, auth.login);
router.post('/auth/logout', auth.logout);
router.get('/auth/session', auth.session);
router.get('/auth/me', requireAuth, auth.me);

// Everything below requires a valid session.
router.use(requireAuth);

router.get('/dashboard', dashboard.overview);

// Employees + availability
router.get('/employees', employees.list);
router.post('/employees', requireManager, employees.create);
router.get('/employees/:id', employees.getOne);
router.patch('/employees/:id', requireManager, employees.update);
router.delete('/employees/:id', requireManager, employees.deactivate);
router.get('/employees/:id/availability', employees.listAvailability);
router.put('/employees/:id/availability', requireManager, employees.setAvailability);

// Pods
router.get('/pods', pods.list);
router.get('/pods/:id', pods.getOne);
router.post('/pods', requireManager, pods.create);
router.patch('/pods/:id', requireManager, pods.update);
router.delete('/pods/:id', requireManager, pods.deactivate);

// Brands
router.get('/brands', brands.list);
router.get('/brands/:id', brands.getOne);
router.post('/brands', requireManager, brands.create);
router.patch('/brands/:id', requireManager, brands.update);
router.delete('/brands/:id', requireManager, brands.deactivate);

// Processes
router.get('/processes', processes.list);
router.get('/processes/:id', processes.getOne);
router.post('/processes', requireManager, processes.create);
router.patch('/processes/:id', requireManager, processes.update);
router.delete('/processes/:id', requireManager, processes.deactivate);

// Resource allocation
router.get('/allocations', allocations.list);
router.post('/allocations', requireManager, allocations.create);
router.patch('/allocations/:id', requireManager, allocations.update);
router.delete('/allocations/:id', requireManager, allocations.remove);

// Leave + comp-off
router.get('/leaves', leaves.list);
router.post('/leaves', leaves.create);
router.get('/leaves/comp-offs', leaves.compOffs);
router.post('/leaves/comp-offs', requireManager, leaves.createCompOff);
router.get('/leaves/:id/impact', leaves.impact);
router.post('/leaves/:id/approve', requireManager, leaves.approve);
router.post('/leaves/:id/reject', requireManager, leaves.reject);
router.post('/leaves/:id/cancel', requireManager, leaves.cancel);

// Public holidays
router.get('/holidays', holidays.list);
router.post('/holidays', requireManager, holidays.create);
router.delete('/holidays/:id', requireManager, holidays.remove);

// Rosters
router.get('/rosters', rosters.list);
router.get('/rosters/latest', rosters.latest);
router.post('/rosters/generate', requireManager, rosters.generate);
router.get('/rosters/:id', rosters.detail);
router.post('/rosters/:id/validate', requireManager, rosters.validateRoster);
router.post('/rosters/:id/publish', requireManager, rosters.publish);
router.post('/rosters/:id/entries', requireManager, rosters.upsertEntry);
router.delete('/rosters/:id/entries/:entryId', requireManager, rosters.deleteEntry);
router.post('/rosters/:id/suggestions', rosters.createSuggestion);
router.patch('/suggestions/:id', requireManager, rosters.reviewSuggestion);

// Coverage intelligence
router.get('/coverage', coverage.coverage);
router.patch('/conflicts/:id', requireManager, coverage.acknowledge);

// Scenario simulator (manager only)
router.get('/simulations', requireManager, simulations.list);
router.post('/simulations', requireManager, simulations.create);
router.get('/simulations/:id', requireManager, simulations.getOne);
router.post('/simulations/:id/apply', requireManager, simulations.apply);
router.post('/simulations/:id/discard', requireManager, simulations.discard);

// Reports
router.get('/reports/summary', reports.summary);
router.get('/reports/audit', requireManager, reports.audit);
router.get('/reports/export', reports.exportCsv);

// Settings
router.get('/settings/rules', settings.getRules);
router.put('/settings/rules', requireManager, settings.updateRules);
router.get('/settings/users', requireManager, settings.listUsers);
router.post('/settings/users', requireManager, settings.createUser);
router.patch('/settings/users/:id', requireManager, settings.updateUser);

module.exports = router;
