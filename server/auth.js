'use strict';
/* Passwords and tokens. No plain passwords are ever stored. */
const crypto = require('node:crypto');

const KEYLEN = 64;

function hashPassword(password){
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, KEYLEN);
  return 'scrypt$' + salt.toString('hex') + '$' + key.toString('hex');
}

function verifyPassword(password, stored){
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const key = crypto.scryptSync(password, salt, expected.length);
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

function newToken(){
  return crypto.randomBytes(32).toString('hex');
}

function passwordProblem(password){
  if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Use letters and numbers.';
  if (password.length > 200) return 'Password is too long.';
  return null;
}

module.exports = { hashPassword, verifyPassword, newToken, passwordProblem };
