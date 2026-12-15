// One health monitor per live socket. Idle chats are normal: only transport
// silence is checked, using a bounded WhatsApp ping before replacing a socket.
function createConnectionHealth({ now = Date.now, interval = setInterval, clear = clearInterval } = {}) {
    let current = null;

    function recover(record, reason) {
        if (current !== record || record.recovering) return;
        record.recovering = true;
        record.reconnect(reason);
    }

    function probe(record) {
        if (current !== record || record.recovering || record.probing || record.state !== 'open') return;
        if (typeof record.socket.query !== 'function') return;
        record.probing = true;
        Promise.resolve().then(() => record.socket.query({
            tag: 'iq',
            attrs: { to: 's.whatsapp.net', type: 'get', xmlns: 'w:p' },
            content: [{ tag: 'ping', attrs: {} }]
        }, 15000)).then(() => {
            if (current === record) record.lastActivity = now();
        }).catch(() => {
            recover(record, 'WhatsApp did not answer the connection check');
        }).finally(() => {
            if (current === record) record.probing = false;
        });
    }

    return {
        attach(socket, reconnect) {
            this.dispose();
            const record = {
                socket, reconnect, state: 'connecting', since: now(), lastActivity: now(),
                recovering: false, probing: false, timers: new Set(), onRawMessage: null
            };
            current = record;
            socket.ev.on('connection.update', ({ connection }) => {
                if (current !== record || !connection) return;
                record.state = connection;
                record.since = now();
                if (connection === 'open') {
                    record.recovering = false;
                    record.lastActivity = now();
                }
            });
            // Any valid incoming frame proves the transport is alive. Never log
            // its contents; only the timestamp is retained.
            record.onRawMessage = () => {
                if (current === record) record.lastActivity = now();
            };
            socket.ws?.on?.('message', record.onRawMessage);
            record.timers.add(interval(() => {
                if (current !== record) return;
                if (record.state === 'open' && (socket.ws?.isClosed || socket.ws?.isClosing)) {
                    recover(record, 'WhatsApp transport closed');
                    return;
                }
                if (record.state !== 'open' && now() - record.since >= 90000) {
                    recover(record, 'WhatsApp connection did not open');
                    return;
                }
                if (record.state === 'open' && now() - record.lastActivity >= 90000) probe(record);
            }, 30000));
        },
        interval(callback, delay) {
            const timer = interval(callback, delay);
            current?.timers.add(timer);
            return timer;
        },
        dispose() {
            const previous = current;
            current = null;
            if (!previous) return;
            for (const timer of previous.timers) clear(timer);
            if (previous.onRawMessage) previous.socket.ws?.off?.('message', previous.onRawMessage);
            previous.socket.ev.removeAllListeners?.();
            try { previous.socket.end?.(new Error('Replacing inactive WhatsApp connection')); } catch {}
        }
    };
}

module.exports = { createConnectionHealth };