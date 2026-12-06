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

module.exports = { normalizePhoneNumber, rememberPairingNumber, getPairingNumber, isConnectionClosed };