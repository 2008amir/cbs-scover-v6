'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pairing = require('./pairing');

test('a pairing number remains available after the socket reconnects', () => {
    const state = {};
    assert.equal(pairing.rememberPairingNumber('+234 916 274 8703', state), '2349162748703');
    assert.equal(pairing.getPairingNumber('', { env: {}, state }), '2349162748703');
});

test('an explicitly configured number takes priority over an earlier pairing number', () => {
    const state = { __cbsScoverPairingNumber: '2341111111111' };
    assert.equal(pairing.getPairingNumber('2342222222222', { env: {}, state }), '2342222222222');
});

test('closed socket errors are recognized for automatic pairing retry', () => {
    assert.equal(pairing.isConnectionClosed(new Error('Connection Closed')), true);
    assert.equal(pairing.isConnectionClosed(new Error('Connection Terminated')), true);
    assert.equal(pairing.isConnectionClosed(new Error('Invalid phone number')), false);
});
test('a reconnect reuses the issued pairing code instead of requesting a new one', () => {
    const state = {};
    pairing.markCodeIssued('2349162748703', 'JEDA-PHVD', 1000, state);
    assert.equal(pairing.activeCode('2349162748703', 60000, state), 'JEDA-PHVD');
    assert.equal(pairing.activeCode('2349162748703', 1000 + pairing.CODE_VALID_MS, state), null);
});
