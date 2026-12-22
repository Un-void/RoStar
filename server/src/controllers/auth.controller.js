const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Pod = require('../models/Pod');
const env = require('../config/env');
const { signToken, extractToken } = require('../middleware/auth');
const { asyncHandler, requireFields } = require('../utils/helpers');
const { badRequest } = require('../utils/errors');
const audit = require('../services/audit.service');

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: env.isProd,
  maxAge: 12 * 60 * 60 * 1000,
  path: '/',
});

async function sessionUser(user) {
  const pod = user.pod ? await Pod.findById(user.pod).lean() : null;
  return { ...user.toSafeJSON(), podName: pod?.name || null };
}

const login = asyncHandler(async (req, res) => {
  requireFields(req.body, ['email', 'password']);
  const email = String(req.body.email).toLowerCase().trim();
  const user = await User.findOne({ email }).select('+passwordHash');
  const valid = user && user.active ? await user.verifyPassword(String(req.body.password)) : false;
  if (!valid) {
    await audit.record({
      action: 'auth.login_failed',
      entityType: 'User',
      actorName: email,
      meta: { ip: req.ip },
      ip: req.ip,
    });
    throw badRequest('Invalid email or password.');
  }

  user.lastLoginAt = new Date();
  await user.save();
  const token = signToken(user);
  res.cookie(env.cookieName, token, cookieOptions());

  const profile = await sessionUser(user);
  await audit.record({ actor: user, action: 'auth.login', entityType: 'User', entityId: user._id, entityLabel: user.email, ip: req.ip });

  res.json({ token, user: profile });
});

const logout = asyncHandler(async (req, res) => {
  res.clearCookie(env.cookieName, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true });
});

/**
 * Non-throwing session probe for the SPA on first load. Returns 200 with
 * `{ user: null }` when there is no valid session, avoiding a noisy 401 in the
 * browser console before the user signs in.
 */
const session = asyncHandler(async (req, res) => {
  const token = extractToken(req);
  if (!token) return res.json({ user: null });
  try {
    const payload = jwt.verify(token, env.jwtSecret);
    const user = await User.findById(payload.sub).select('-passwordHash');
    if (!user || !user.active) return res.json({ user: null });
    return res.json({ user: await sessionUser(user) });
  } catch {
    return res.json({ user: null });
  }
});

const me = asyncHandler(async (req, res) => {
  res.json({ user: await sessionUser(req.user) });
});

module.exports = { login, logout, session, me };
