'use strict';

function normalizePhoneNumber(value) {
    return String(value || '').replace(/\D/g, '');
}

function rememberPairingNumber(value, state = globalThis) {
    const number = normalizePhoneNumber(value);
    if (number) state.__cbsScoverPairingNumber = number;
    return number;
}

function getPairingNumber(explicit, { env = process.env, state = globalThis } = {}) {
    return normalizePhoneNumber(explicit) ||
        normalizePhoneNumber(env.PAIR_NUMBER) ||
        normalizePhoneNumber(state.__cbsScoverPairingNumber);
}

function isConnectionClosed(error) {
    const message = error?.message || String(error || '');
    return /Connection Closed|Connection Terminated/i.test(message);
}

const CODE_VALID_MS = 170000;

function markCodeIssued(number, code, now = Date.now(), state = globalThis) {
    state.__cbsScoverPairingCode = { number: normalizePhoneNumber(number), code, at: now };
}

function activeCode(number, now = Date.now(), state = globalThis) {
    const c = state.__cbsScoverPairingCode;
    if (!c || c.number !== normalizePhoneNumber(number) || now - c.at >= CODE_VALID_MS) return null;
    return c.code;
}

module.exports = { CODE_VALID_MS, markCodeIssued, activeCode, normalizePhoneNumber, rememberPairingNumber, getPairingNumber, isConnectionClosed };