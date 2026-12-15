const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { patchGroupStatusMedia } = require('./baileys-status-compat');

test('installed library preserves wrapped media and native group-status routing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-compat-'));
    try {
        const original = fs.readFileSync(path.join(__dirname, '../node_modules/baileys/lib/Socket/messages-send.js'), 'utf8');
        for (const name of ['baileys', '@whiskeysockets/baileys']) {
            const file = path.join(root, 'node_modules', name, 'lib', 'Socket', 'messages-send.js');
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, original.replace('        message = normalizeMessageContent(message) || {};\n', ''));
        }
        patchGroupStatusMedia(root);
        const file = path.join(root, 'node_modules/baileys/lib/Socket/messages-send.js');
        const patched = fs.readFileSync(file, 'utf8');
        patchGroupStatusMedia(root);
        assert.equal(fs.readFileSync(file, 'utf8'), patched, 'patch is idempotent');
        assert.equal(fs.readFileSync(path.join(root, 'node_modules/@whiskeysockets/baileys/lib/Socket/messages-send.js'), 'utf8'), patched);
        assert.match(patched, /hasGroupStatusWrapper\(message\)/);
        assert.match(patched, /is_group_status/);

        const real = require('baileys');
        for (const [type, payload] of [
            ['imageMessage', {}], ['videoMessage', { gifPlayback: true }],
            ['audioMessage', { ptt: true }], ['extendedTextMessage', { text: 'Status' }]
        ]) {
            const message = {
                groupStatusMessageV2: { message: { [type]: payload } },
                messageContextInfo: { messageSecret: Buffer.alloc(32, 1) }
            };
            assert.equal(real.getContentType(real.normalizeMessageContent(message)), type);
            const decoded = real.proto.Message.decode(real.proto.Message.encode(message).finish());
            assert.ok(real.hasGroupStatusWrapper(decoded));
            assert.ok(decoded.groupStatusMessageV2.message[type]);
            assert.equal(decoded[type], null, 'no normal chat media outside status');
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
