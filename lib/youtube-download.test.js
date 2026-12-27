const test = require('node:test');
const assert = require('node:assert/strict');
const { handleYoutubeDownload, downloadYoutube, downloadLink, searchYoutube, downloadDirectYoutube, DETAILS_TARGET_MS, SEARCH_TIMEOUT_MS, PLAY_TARGET_MS, AUDIO_HEDGE_MS } = require('./youtube-download');
const fs = require('fs');
const { EventEmitter } = require('events');

const audio = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(2048)]);
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(2048)]);
const video = { url: 'https://youtube.com/watch?v=sz-5kP-r758', title: 'Amanar Kauna', timestamp: '2:53' };

test('provider normalization supports both Neosoft and fallback responses', () => {
    assert.equal(downloadLink({ status: true, download: 'https://cdn.test/a.mp3' }).url, 'https://cdn.test/a.mp3');
    assert.equal(downloadLink({ success: true, result: { download_url: 'https://cdn.test/a.mp4' } }).url, 'https://cdn.test/a.mp4');
    assert.equal(downloadLink({ status: false, download: 'https://cdn.test/error' }), null);
});

test('David Cyril V2 nested download is accepted and a failed primary still delivers audio', async () => {
    const response = { success: true, status: 200, result: { title: 'Baila Lento', duration: 84, download: 'https://cdn.test/v2.mp3' } };
    assert.equal(downloadLink(response).url, 'https://cdn.test/v2.mp3');
    const result = await downloadYoutube(video.url, 'mp3', {
        providers: ['primary', 'v2'], http: { get: async url => {
            if (url === 'primary') throw Object.assign(new Error('not found'), { response: { status: 404 } });
            return { data: url === 'v2' ? response : audio };
        } }, normalize: async buffer => buffer
    });
    assert.deepEqual(result.buffer, audio);
    assert.equal(result.title, 'Baila Lento');
});

test('duration metadata accepts seconds, duration objects and YouTube ISO durations', () => {
    const { metadata } = require('./youtube-download');
    assert.equal(metadata({ duration: 84 }).timestamp, '1:24');
    assert.equal(metadata({ duration: { seconds: 173 } }).timestamp, '2:53');
    assert.equal(metadata({ timestamp: 'PT1H2M3S' }).timestamp, '1:02:03');
    assert.equal(metadata({ timestamp: '0:00', seconds: 85 }).timestamp, '1:25');
});

test('upload metadata displays the actual date instead of relative age when available', () => {
    const { metadata } = require('./youtube-download');
    assert.equal(metadata({ uploadDate: '2026-6-7', ago: '6mo ago' }).ago, '2026-06-07');
    assert.equal(metadata({ publishedAt: '2026-06-07T10:20:30Z' }).uploadDate, '2026-06-07');
    assert.equal(metadata({ ago: '6 months ago' }).uploadDate, '');
});

test('title search fills missing upload date from the same video details', async () => {
    const result = await searchYoutube('Baila Lento', { key: '', publicSearch: async query => {
        if (typeof query === 'string') return { videos: [{ ...video, ago: '6 months ago' }] };
        assert.equal(query.videoId, 'sz-5kP-r758');
        return { ...video, uploadDate: '2026-6-7' };
    } });
    assert.equal(result.videos[0].timestamp, '2:53');
    assert.equal(result.videos[0].uploadDate, '2026-06-07');
});

test('metadata lookup cannot substitute another video or block after failure', async () => {
    for (const detail of [() => { throw new Error('offline'); }, () => ({ ...video, url: 'https://youtube.com/watch?v=VxkOd7z96-k', uploadDate: '2026-6-7' })]) {
        const result = await searchYoutube('song', { key: '', publicSearch: async query => typeof query === 'string' ? { videos: [video] } : detail() });
        assert.equal(result.videos[0].url, 'https://www.youtube.com/watch?v=sz-5kP-r758');
        assert.equal(result.videos[0].uploadDate, '');
    }
});

test('current music endpoints precede legacy services and preserve their response shapes', () => {
    const { providers } = require('./youtube-download');
    const list = providers('https://www.youtube.com/watch?v=ox4tmEV6-QU', 'mp3');
    assert.match(list[0], /^https:\/\/apis\.davidcyril\.name\.ng\/download\/ytmp3\?url=/);
    assert.match(list[1], /^https:\/\/apis\.davidcyril\.name\.ng\/download\/ytmp3-v2\?url=/);
    const knight = new URL(list[2]);
    assert.equal(knight.origin + knight.pathname, 'https://knightbotapi.stream/api/download/ytaudio');
    assert.equal(knight.searchParams.get('apikey'), 'knight');
    assert.equal(knight.searchParams.get('format'), '128kbps');
    assert.equal(knight.searchParams.get('url'), 'https://www.youtube.com/watch?v=ox4tmEV6-QU');
    assert.match(list[3], /^https:\/\/eliteprotech-apis\.zone\.id\/download\/ytmp3\?url=/);
    assert.match(list[4], /^https:\/\/eliteprotech-apis\.zone\.id\/download\/ytdl\?url=/);
    assert.equal(downloadLink({ status: true, download: { title: 'Lily', downloadUrl: 'https://cdn.test/s.mp3' } }).url, 'https://cdn.test/s.mp3');
    assert.equal(downloadLink({ success: true, title: 'Lily', link: 'https://cdn.test/t.mp3' }).url, 'https://cdn.test/t.mp3');
});

test('reported song uses current domain and relays only validated converted audio', async () => {
    const url = 'https://www.youtube.com/watch?v=VxkOd7z96-k';
    const calls = [];
    let conversions = 0;
    const result = await downloadYoutube(url, 'mp3', {
        http: { get: async (endpoint, config) => {
            calls.push(endpoint);
            if (endpoint === `https://apis.davidcyril.name.ng/download/ytmp3?url=${encodeURIComponent(url)}`) {
                return { data: { creator: 'David Cyril', status: 200, success: true, result: {
                    type: 'audio', format: 'mp3', title: 'sma$her & MC DA$ILVA - BAILA LENTO',
                    download_url: 'https://cdn.test/current.mp3'
                } } };
            }
            assert.equal(endpoint, 'https://cdn.test/current.mp3');
            assert.equal(config.maxContentLength, 25 * 1024 * 1024);
            return { data: audio };
        } },
        normalize: async (buffer, type) => {
            conversions++; assert.equal(type, 'mp3'); assert.deepEqual(buffer, audio); return buffer;
        },
        direct: () => assert.fail('A working provider must not invoke restricted direct YouTube')
    });
    assert.equal(result.title, 'sma$her & MC DA$ILVA - BAILA LENTO');
    assert.deepEqual(result.buffer, audio);
    assert.equal(conversions, 1);
    assert.equal(calls.length, 2);
});

test('Knight fallback downloads validated audio once without receiving David Cyril credentials', async () => {
    const { providers } = require('./youtube-download');
    const requested = 'https://www.youtube.com/watch?v=VxkOd7z96-k';
    const endpoints = providers(requested, 'mp3');
    let conversions = 0;
    let files = 0;
    const result = await downloadYoutube(requested, 'mp3', {
        env: { DAVID_CYRIL_API_KEY: 'test-only-provider-key' },
        http: { get: async (url, config) => {
            if (url === endpoints[0] || url === endpoints[1]) {
                throw Object.assign(new Error('unavailable'), { response: { status: 404 } });
            }
            assert.equal(config.headers['X-API-Key'], undefined);
            if (url === endpoints[2]) return { data: { status: 200, success: true, result: {
                title: 'sma$her & MC DA$ILVA - BAILA LENTO',
                download: 'https://knightbotapi.stream/files/test.mp3'
            } } };
            assert.equal(url, 'https://knightbotapi.stream/files/test.mp3');
            assert.equal(config.maxContentLength, 25 * 1024 * 1024);
            files++;
            return { data: audio };
        } },
        normalize: async buffer => { conversions++; return buffer; },
        direct: () => assert.fail('Knight success must not invoke restricted direct downloading')
    });
    assert.equal(result.title, 'sma$her & MC DA$ILVA - BAILA LENTO');
    assert.deepEqual(result.buffer, audio);
    assert.equal(files, 1);
    assert.equal(conversions, 1);
});

test('Knight download aliases are accepted but failed responses and webpages are rejected', async () => {
    for (const field of ['download', 'dl_url', 'dl']) {
        assert.equal(downloadLink({ success: true, result: { [field]: 'https://cdn.test/song.mp3' } }).url,
            'https://cdn.test/song.mp3');
    }
    assert.equal(downloadLink({ success: false, result: { dl: 'https://cdn.test/song.mp3' } }), null);
    await assert.rejects(downloadYoutube(video.url, 'mp3', {
        providers: ['knight'], http: { get: async url => ({ data: url === 'knight'
            ? { success: true, result: { dl_url: 'https://cdn.test/page' } }
            : Buffer.from('<!doctype html>' + 'not audio'.repeat(300)) }) },
        normalize: () => assert.fail('A webpage must never reach conversion')
    }), { code: 'DOWNLOAD_UNAVAILABLE' });
});

test('a failed primary video resolver falls through to a downloadable provider', async () => {
    const calls = [];
    const http = { get: async url => {
        calls.push(url);
        if (url === 'primary') throw Object.assign(new Error('rate limited'), { response: { status: 429 } });
        if (url === 'fallback') return { data: { success: true, result: { title: 'Amanar Kauna', download_url: 'https://cdn.test/video' } } };
        return { data: mp4 };
    } };
    const result = await downloadYoutube(video.url, 'mp4', { http, providers: ['primary', 'fallback'], normalize: async (_, type) => {
        assert.equal(type, 'mp4'); return Buffer.from('normalized playable mp4');
    } });
    assert.equal(result.title, 'Amanar Kauna');
    assert.deepEqual(calls, ['primary', 'fallback', 'https://cdn.test/video']);
});

test('David Cyril authentication is restricted to its current endpoints', () => {
    const { providerHeaders } = require('./youtube-download');
    const env = { DAVID_CYRIL_API_KEY: 'test-only-provider-key' };
    assert.deepEqual(providerHeaders('https://apis.davidcyril.name.ng/download/ytmp3?url=example', env), { 'X-API-Key': env.DAVID_CYRIL_API_KEY });
    assert.deepEqual(providerHeaders('https://apis.davidcyril.name.ng/download/ytmp3-v2', env), { 'X-API-Key': env.DAVID_CYRIL_API_KEY });
    for (const endpoint of ['https://cdn.test/audio.mp3', 'https://apis.davidcyriltech.my.id/download/ytmp3',
        'https://apis.davidcyril.name.ng.evil.test/download/ytmp3', 'http://apis.davidcyril.name.ng/download/ytmp3',
        'https://user@apis.davidcyril.name.ng/download/ytmp3', 'https://apis.davidcyril.name.ng/unrelated', 'invalid']) {
        assert.deepEqual(providerHeaders(endpoint, env), {});
    }
    assert.deepEqual(providerHeaders('https://apis.davidcyril.name.ng/download/ytmp3', {}), {});
});

test('authenticated resolver never forwards its key to media downloads or redirects', async () => {
    const endpoint = 'https://apis.davidcyril.name.ng/download/ytmp3?url=example';
    let fileRequests = 0;
    await downloadYoutube(video.url, 'mp3', {
        env: { DAVID_CYRIL_API_KEY: 'test-only-provider-key' }, providers: [endpoint],
        http: { get: async (url, config) => {
            if (url === endpoint) {
                assert.equal(config.headers['X-API-Key'], 'test-only-provider-key');
                assert.equal(config.maxRedirects, 0);
                assert.equal(new URL(url).searchParams.has('apikey'), false);
                return { data: { result: { download_url: 'https://cdn.test/audio.mp3' } } };
            }
            assert.equal(config.headers['X-API-Key'], undefined);
            fileRequests++; return { data: audio };
        } }, normalize: async buffer => buffer
    });
    assert.equal(fileRequests, 1);
});

test('rejected David Cyril authentication still permits free music fallback without exposing the key', async () => {
    const endpoint = 'https://apis.davidcyril.name.ng/download/ytmp3';
    let attempts = 0;
    const result = await downloadYoutube(video.url, 'mp3', {
        env: { DAVID_CYRIL_API_KEY: 'test-only-provider-key' }, providers: [endpoint, 'free'],
        http: { get: async (url, config) => {
            if (url === endpoint) {
                attempts++; throw Object.assign(new Error('test-only-provider-key'), { response: { status: 401 } });
            }
            assert.equal(config.headers['X-API-Key'], undefined);
            return { data: url === 'free' ? { download: 'https://cdn.test/audio.mp3' } : audio };
        } }, normalize: async buffer => buffer
    });
    assert.deepEqual(result.buffer, audio);
    assert.equal(attempts, 1);
});

test('HTML downloads and failed conversions are never sent as media', async () => {
    const http = { get: async url => url === 'provider' ? { data: { download: 'https://cdn.test/error' } } : { data: Buffer.from('<html>' + 'error'.repeat(400)) } };
    await assert.rejects(downloadYoutube(video.url, 'mp3', { http, providers: ['provider'], normalize: () => assert.fail('HTML reached converter') }), { code: 'DOWNLOAD_UNAVAILABLE' });
    http.get = async url => url === 'provider' ? { data: { download: 'https://cdn.test/audio' } } : { data: audio };
    await assert.rejects(downloadYoutube(video.url, 'mp3', { http, providers: ['provider'], normalize: async () => { throw new Error('invalid audio'); } }), { code: 'AUDIO_CONVERSION_FAILED' });
});

function flow(type, overrides = {}) {
    const events = [];
    let now = 0;
    let detailsAt;
    let mediaAt;
    const socket = { user: { id: 'bot@s.whatsapp.net' }, waUploadToServer: () => {},
        sendMessage: async (_, content) => {
            if (content.text?.startsWith('*CBS-SCOVER-V1') || content.caption?.includes('𝑴𝑼𝑺𝑰𝑪')) { events.push('details'); detailsAt = now; }
        },
        relayMessage: async (_, content) => { events.push('relay'); assert.ok(content[type === 'mp3' ? 'audioMessage' : 'videoMessage']); mediaAt = now; }
    };
    const options = { search: async query => { assert.equal(query, 'amanar kauna song'); return { videos: [video] }; },
        download: async (_, format) => { assert.equal(format, type); now += 30000; events.push('download'); return { buffer: audio }; },
        baileys: {
            prepareWAMessageMedia: async () => { now += 12000; events.push('upload'); return { [type === 'mp3' ? 'audioMessage' : 'videoMessage']: {} }; },
            generateWAMessageFromContent: (_, message) => ({ key: { id: 'ready' }, message })
        }, ...overrides
    };
    return { run: () => handleYoutubeDownload(socket, { chat: 'test@s.whatsapp.net', key: { id: 'request' } }, 'amanar kauna song', type, '.', type === 'mp3' ? 'play' : 'video', options), events, gap: () => mediaAt - detailsAt, detailsAt: () => detailsAt };
}

test('play details appear within the three-second target before a slow audio download or upload', async () => {
    const f = flow('mp3'); await f.run();
    assert.deepEqual(f.events, ['details', 'download', 'upload', 'relay']);
    assert.equal(DETAILS_TARGET_MS, 3000);
    assert.ok(f.detailsAt() < 3000);
    assert.equal(f.gap(), 42000);
});

test('.play reacts first, sends matching YouTube information, then sends playable audio', async () => {
    const events = [];
    const request = { chat: 'test@s.whatsapp.net', key: { id: 'play-sequence' } };
    const socket = {
        user: { id: 'bot@s.whatsapp.net' }, waUploadToServer: () => {},
        sendMessage: async (_, content) => {
            if (content.react?.text === '🎵') {
                await new Promise(resolve => setTimeout(resolve, 10));
                assert.equal(content.react.key, request.key);
                events.push('reaction');
            } else if (content.caption) {
                assert.equal(content.image.url, 'https://i.ytimg.com/vi/sz-5kP-r758/hqdefault.jpg');
                assert.ok(content.caption.includes('𝑨𝒎𝒂𝒏𝒂𝒓 𝑲𝒂𝒖𝒏𝒂'));
                assert.ok(content.caption.includes('youtube.com/watch?v=sz-5kP-r758'));
                events.push('youtube-info');
            }
        },
        relayMessage: async (_, content) => {
            assert.deepEqual(content.audioMessage.buffer, audio);
            events.push('audio');
        }
    };
    await handleYoutubeDownload(socket, request, 'amanar kauna song', 'mp3', '.', 'play', {
        search: async () => ({ videos: [video] }),
        download: async (url, type) => {
            assert.equal(url, 'https://www.youtube.com/watch?v=sz-5kP-r758');
            assert.equal(type, 'mp3');
            assert.deepEqual(events, ['reaction', 'youtube-info']);
            return { buffer: audio };
        },
        baileys: {
            prepareWAMessageMedia: async content => {
                assert.equal(content.mimetype, 'audio/mpeg');
                assert.equal(content.ptt, false);
                assert.equal(content.fileName, 'Amanar Kauna.mp3');
                return { audioMessage: { buffer: content.audio } };
            },
            generateWAMessageFromContent: (_, message) => ({ key: { id: 'audio-ready' }, message })
        }
    });
    assert.deepEqual(events, ['reaction', 'youtube-info', 'audio']);
});

test('.video sends its details only after the actual video has been relayed', async () => {
    const f = flow('mp4'); await f.run();
    assert.deepEqual(f.events, ['download', 'upload', 'relay', 'details']);
});

test('.play overlaps picture delivery with full audio preparation and meets the ten-second target on bounded services', async () => {
    let now = 0;
    let cardDelivered = false;
    let releaseCard;
    const cardReady = new Promise(resolve => { releaseCard = resolve; });
    const events = [];
    const socket = {
        user: { id: 'bot@s.whatsapp.net' }, waUploadToServer: () => {},
        sendMessage: async (_, content) => {
            if (content.react?.text === '🎵') { now = 100; events.push('reaction'); }
            if (content.caption) { events.push('card-start'); await cardReady; cardDelivered = true; events.push('card-delivered'); }
        },
        relayMessage: async (_, content) => {
            assert.equal(cardDelivered, true);
            assert.deepEqual(content.audioMessage.buffer, audio);
            events.push('audio-delivered');
        }
    };
    await handleYoutubeDownload(socket, { chat: 'chat', key: { id: 'overlap' } }, 'amanar kauna song', 'mp3', '.', 'play', {
        search: async () => { now += 500; return { videos: [video] }; },
        download: async () => {
            assert.equal(cardDelivered, false);
            events.push('download'); now += 4000; return { buffer: audio };
        },
        baileys: {
            prepareWAMessageMedia: async content => {
                assert.equal(cardDelivered, false);
                now += 2000; events.push('upload'); releaseCard();
                return { audioMessage: { buffer: content.audio } };
            },
            generateWAMessageFromContent: (_, message) => ({ key: { id: 'sent' }, message })
        }
    });
    assert.equal(PLAY_TARGET_MS, 10000);
    assert.equal(now, 6600);
    assert.ok(now < PLAY_TARGET_MS);
    assert.deepEqual(events, ['reaction', 'card-start', 'download', 'upload', 'card-delivered', 'audio-delivered']);
});

test('a stalled primary audio provider is hedged without duplicate conversion or waiting for its timeout', async () => {
    const calls = [];
    let primarySignal;
    let conversions = 0;
    const http = { get: async (url, config) => {
        calls.push(url);
        if (url === 'primary') {
            primarySignal = config.signal;
            assert.ok(config.timeout > 0 && config.timeout <= 25000);
            return new Promise((_, reject) => config.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
        }
        if (url === 'fallback') return { data: { download: 'https://cdn.test/full.mp3' } };
        assert.equal(config.timeout, 60000);
        return { data: audio };
    } };
    const started = Date.now();
    const result = await downloadYoutube(video.url, 'mp3', { http, providers: ['primary', 'fallback', 'unused'], normalize: async buffer => {
        conversions++; assert.deepEqual(buffer, audio); return buffer;
    } });
    assert.equal(AUDIO_HEDGE_MS, 800);
    assert.ok(Date.now() - started < PLAY_TARGET_MS);
    assert.deepEqual(result.buffer, audio);
    assert.equal(conversions, 1);
    assert.equal(primarySignal.aborted, true);
    assert.deepEqual(calls, ['primary', 'fallback', 'https://cdn.test/full.mp3']);
});

test('a transient audio provider 502 retries once within the resolver deadline and converts once', async () => {
    let requests = 0, conversions = 0;
    const result = await downloadYoutube('https://www.youtube.com/watch?v=BG-anHt4vzw', 'mp3', {
        providers: ['primary'], http: { get: async (url, options) => {
            if (url === 'primary') {
                requests++;
                assert.ok(options.timeout <= 25000);
                if (requests === 1) throw Object.assign(new Error('private signed URL'), { response: { status: 502 } });
                return { data: { download: 'https://cdn.test/audio' } };
            }
            return { data: audio };
        } }, normalize: async buffer => { conversions++; return buffer; }
    });
    assert.equal(requests, 2);
    assert.equal(conversions, 1);
    assert.deepEqual(result.buffer, audio);
});

test('permanent audio denials are not retried and failure causes omit provider secrets', async () => {
    let requests = 0;
    await assert.rejects(downloadYoutube(video.url, 'mp3', { providers: ['primary'], http: { get: async () => {
        requests++;
        throw Object.assign(new Error('https://cdn.test/?token=secret-value'), { response: { status: 403, data: 'secret-value' } });
    } } }), error => error.code === 'DOWNLOAD_UNAVAILABLE' && error.message === 'Audio provider 1: HTTP 403');
    assert.equal(requests, 1);
});

test('reported song falls back from a successful HTML download page to real audio', async () => {
    let conversions = 0;
    const result = await downloadYoutube('https://www.youtube.com/watch?v=sz-5kP-r758', 'mp3', {
        providers: ['stale', 'working'],
        http: { get: async url => {
            if (url === 'stale') return { data: { success: true, result: { download_url: 'https://cdn.test/page.mp3' } } };
            if (url === 'working') return { data: { download: 'https://cdn.test/audio.mp3' } };
            return { data: url.endsWith('page.mp3') ? Buffer.from('<!DOCTYPE html><html>' + 'page'.repeat(600)) : audio };
        } },
        normalize: async buffer => { conversions++; assert.deepEqual(buffer, audio); return buffer; }
    });
    assert.deepEqual(result.buffer, audio);
    assert.equal(conversions, 1);
});

test('reported song preserves the real YouTube denial after a stale provider returns HTML', async () => {
    await assert.rejects(downloadYoutube('https://www.youtube.com/watch?v=sz-5kP-r758', 'mp3', {
        providers: ['stale'], http: { get: async url => ({ data: url === 'stale'
            ? { download: 'https://cdn.test/page.mp3' }
            : Buffer.from('<!DOCTYPE html><html>' + 'page'.repeat(600)) }) },
        normalize: () => assert.fail('Webpage reached conversion'),
        direct: async () => { throw Object.assign(new Error('private provider diagnostic'), { code: 'YOUTUBE_ACCESS_RESTRICTED' }); }
    }), error => error.code === 'YOUTUBE_ACCESS_RESTRICTED' &&
        error.message === 'Audio provider 1: PROVIDER_RETURNED_WEBPAGE\nDirect download: YOUTUBE_ACCESS_RESTRICTED');
});

test('failed overlapped audio preparation never relays a broken file or leaks an unhandled rejection', async () => {
    const replies = [];
    await handleYoutubeDownload({
        sendMessage: async (_, content) => { replies.push(content); },
        relayMessage: () => assert.fail('Failed audio was relayed')
    }, { chat: 'chat', key: { id: 'failed-audio' } }, 'song', 'mp3', '.', 'play', {
        search: async () => ({ videos: [video] }),
        download: async () => { throw Object.assign(new Error('DOWNLOAD_UNAVAILABLE'), { code: 'DOWNLOAD_UNAVAILABLE' }); },
        baileys: {}
    });
    assert.ok(replies.some(content => content.caption));
    assert.ok(replies.some(content => content.text?.includes('could not supply a playable file')));
});

test('genuine MP3 preserves every original audio packet without a slow second lossy encode', async () => {
    const { spawnSync } = require('child_process');
    const binary = require('@ffmpeg-installer/ffmpeg').path;
    const source = spawnSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.3', '-f', 'mp3', 'pipe:1']);
    assert.equal(source.status, 0);
    const output = await require('./youtube-download').normalize(source.stdout, 'mp3');
    const packets = buffer => {
        const result = spawnSync(binary, ['-v', 'error', '-i', 'pipe:0', '-map', '0:a:0', '-c:a', 'copy', '-f', 'data', 'pipe:1'], { input: buffer });
        assert.equal(result.status, 0);
        return result.stdout;
    };
    assert.ok(output.length > 1024);
    assert.deepEqual(packets(output), packets(source.stdout));
});

test('unavailable video never announces unverified watch details or relays a broken file', async () => {
    const f = flow('mp4', { download: async () => { throw Object.assign(new Error('unavailable'), { code: 'DOWNLOAD_UNAVAILABLE' }); } });
    await f.run(); assert.deepEqual(f.events, []);
});

test('audio and video share the 25 MB host media ceiling', () => {
    const { LIMITS } = require('./youtube-download');
    assert.equal(LIMITS.mp3, 25 * 1024 * 1024);
    assert.equal(LIMITS.mp4, 25 * 1024 * 1024);
});

test('invalid video result cannot reach download or be sent as a watch link', async () => {
    const f = flow('mp4', {
        search: async () => ({ videos: [{ title: 'Song', url: 'https://example.test/not-a-video' }] }),
        download: () => assert.fail('Invalid source reached downloader')
    });
    await f.run();
    assert.deepEqual(f.events, []);
});

test('real H264 video is normalized without re-encoding video packets', async () => {
    const { spawnSync } = require('child_process');
    const binary = require('@ffmpeg-installer/ffmpeg').path;
    const source = spawnSync(binary, ['-v', 'error', '-threads', '1', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=0.5',
        '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-f', 'matroska', 'pipe:1']);
    assert.equal(source.status, 0);
    const result = await require('./youtube-download').normalize(source.stdout, 'mp4');
    const packets = buffer => {
        const probe = spawnSync(binary, ['-v', 'error', '-i', 'pipe:0', '-map', '0:v:0', '-c:v', 'copy', '-f', 'h264', 'pipe:1'], { input: buffer });
        assert.equal(probe.status, 0);
        return probe.stdout;
    };
    assert.ok(result.length > 1024);
    assert.deepEqual(packets(result), packets(source.stdout));
});

test('official YouTube key is used for metadata only and does not wait for slower public search', async () => {
    const result = await searchYoutube('amanar kauna song', {
        key: 'test-only-credential', publicSearch: () => new Promise(() => {}),
        http: { get: async (url, config) => {
            if (url === 'https://www.googleapis.com/youtube/v3/videos') {
                assert.equal(config.params.id, 'sz-5kP-r758');
                return { data: { items: [{ id: 'sz-5kP-r758', snippet: { publishedAt: '2026-06-07T00:00:00Z' },
                    contentDetails: { duration: 'PT2M53S' }, statistics: { viewCount: '123' } }] } };
            }
            assert.equal(url, 'https://www.googleapis.com/youtube/v3/search');
            assert.equal(config.headers['x-goog-api-key'], 'test-only-credential');
            assert.equal(config.params.q, 'amanar kauna song');
            assert.equal(config.timeout, SEARCH_TIMEOUT_MS);
            assert.equal(SEARCH_TIMEOUT_MS, 8000);
            assert.equal(config.params.key, undefined);
            return { data: { items: [{ id: { videoId: 'sz-5kP-r758' }, snippet: { title: 'Amanar Kauna' } }] } };
        } }
    });
    assert.equal(result.videos[0].url, 'https://www.youtube.com/watch?v=sz-5kP-r758');
    assert.equal(result.videos[0].timestamp, '2:53');
    assert.equal(result.videos[0].uploadDate, '2026-06-07');
    assert.equal(result.videos[0].views, '123');
});

test('a failed official search still uses public metadata without borrowing Gemini keys', async () => {
    const result = await searchYoutube('amanar kauna song', { key: 'test-only-credential',
        publicSearch: async () => ({ videos: [video] }), http: { get: async () => { throw new Error('quota'); } } });
    assert.equal(result.videos[0].title, 'Amanar Kauna');
});

test('video bypasses the failing third-party providers and selects direct YouTube download', async () => {
    const result = await downloadYoutube(video.url, 'mp4', {
        http: { get: () => assert.fail('Third-party provider was called') },
        direct: async (url, type) => { assert.equal(url, video.url); assert.equal(type, 'mp4'); return { buffer: mp4 }; }
    });
    assert.deepEqual(result.buffer, mp4);
});

test('direct downloader validates, converts and cleans temporary video files', async () => {
    let output;
    const result = await downloadDirectYoutube(video.url, 'mp4', {
        spawn: (_, args) => {
            assert.ok(args.includes('--ignore-config'));
            assert.equal(args.includes('--cookies'), false);
            assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=sz-5kP-r758');
            output = args[args.indexOf('--output') + 1];
            const proc = new EventEmitter(); proc.stderr = new EventEmitter(); proc.kill = () => {};
            setImmediate(() => { fs.writeFileSync(output, mp4); proc.emit('close', 0); });
            return proc;
        }, normalize: async (buffer, type) => { assert.deepEqual(buffer, mp4); assert.equal(type, 'mp4'); return mp4; }
    });
    assert.deepEqual(result.buffer, mp4);
    assert.equal(fs.existsSync(output), false);
});

test('YouTube verification stops direct downloads without provider retries or leaked diagnostics', async () => {
    await assert.rejects(downloadDirectYoutube(video.url, 'mp4', { spawn: () => {
        const proc = new EventEmitter(); proc.stderr = new EventEmitter(); proc.kill = () => {};
        setImmediate(() => { proc.stderr.emit('data', 'Sign in to confirm you are not a bot'); proc.emit('close', 1); });
        return proc;
    } }), { code: 'YOUTUBE_ACCESS_RESTRICTED', message: 'YOUTUBE_ACCESS_RESTRICTED' });
});

test('non-YouTube URLs cannot reach the direct downloader', async () => {
    await assert.rejects(downloadDirectYoutube('https://example.test/private', 'mp4', { spawn: () => assert.fail('Invalid URL executed') }), { code: 'INVALID_VIDEO' });
});

test('video title search uses Dailymotion without invoking music or YouTube search', async () => {
    const { searchVideo } = require('./youtube-download');
    const result = await searchVideo('amanar kauna song', { http: { get: async (url, options) => {
        assert.equal(url, 'https://api.dailymotion.com/videos');
        assert.equal(options.params.search, 'amanar kauna song');
        return { data: { list: [{ id: 'x123', url: 'https://www.dailymotion.com/video/x123', title: 'Amanar Kauna', duration: 125 }] } };
    } } });
    assert.equal(result.videos[0].source, 'Dailymotion');
    assert.equal(result.videos[0].timestamp, '2:05');
});

test('Dailymotion search does not replace a missing song with an unrelated clip', async () => {
    const { searchVideo } = require('./youtube-download');
    const result = await searchVideo('amanar kauna song', { http: { get: async () => ({ data: { list: [{ url: 'https://www.dailymotion.com/video/x123', title: 'Amanar travel', duration: 30 }] } }) } });
    assert.equal(result.videos.length, 0);
});

test('video accepts public Dailymotion URLs but rejects arbitrary hosts and embedded credentials', async () => {
    const { dailymotionUrl, downloadVideo, searchVideo } = require('./youtube-download');
    assert.equal(dailymotionUrl('https://dai.ly/x2fos9'), 'https://www.dailymotion.com/video/x2fos9');
    for (const url of ['http://127.0.0.1/private', 'https://dailymotion.com.evil.test/video/x123', 'https://user:pass@www.dailymotion.com/video/x123']) {
        await assert.rejects(searchVideo(url), { code: 'VIDEO_SOURCE_UNSUPPORTED' });
    }
    const result = await downloadVideo('https://dai.ly/x2fos9', 'mp4', { direct: async (url, type) => {
        assert.equal(type, 'mp4'); return { buffer: mp4 };
    } });
    assert.deepEqual(result.buffer, mp4);
});