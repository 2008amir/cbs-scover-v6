import readline from 'readline'
import fs from 'fs'
import path from 'path'
import http from 'http'
import pino from 'pino'
import { Boom } from '@hapi/boom'
import chalk from 'chalk'
import { fileURLToPath, pathToFileURL } from 'url'
import { useMultiFileAuthState, DisconnectReason, Browsers } from '@whiskeysockets/baileys'
import { smsg, makeWASocket, bind, sendNotification, getGroupMetadata } from './lib/myfunc.js'
import { suppressSignalLogs } from './lib/filter.js'
import './config.js'
import menuButtons from '../lib/menu-buttons.js'
import ownerRegistry from '../lib/owners.js'
import commandLayer from '../lib/v2/index.js'
import errorReporting from '../lib/error-reporting.js'

suppressSignalLogs()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isStandalone = import.meta.url === pathToFileURL(process.argv[1] || '').href
const pluginDir = path.join(__dirname, 'plugins')
const eventDir = path.join(__dirname, 'lib', 'events')

const settingsPath = path.join(__dirname, 'lib', 'database', 'settings.json')
global.autoFollowChannels = ['120363287352245413@newsletter']
const defaultSettings = {
    prefix: '.',
    mode: 'self',
    autoViewStatus: false,
    autoLikeStatus: false,
    autoRead: false,
    autoRecording: false,
    autoTyping: false,
    autoRecordType: false
}
if (!global.botname) try {
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
    global.prefix = typeof saved.prefix === 'string' ? saved.prefix : defaultSettings.prefix
    global.botMode = saved.mode === 'public' ? 'public' : defaultSettings.mode
    global.autoViewStatus = typeof saved.autoViewStatus === 'boolean' ? saved.autoViewStatus : defaultSettings.autoViewStatus
    global.autoLikeStatus = typeof saved.autoLikeStatus === 'boolean' ? saved.autoLikeStatus : defaultSettings.autoLikeStatus
    global.autoRead = typeof saved.autoRead === 'boolean' ? saved.autoRead : defaultSettings.autoRead
    global.autoRecording = typeof saved.autoRecording === 'boolean' ? saved.autoRecording : defaultSettings.autoRecording
    global.autoTyping = typeof saved.autoTyping === 'boolean' ? saved.autoTyping : defaultSettings.autoTyping
    global.autoRecordType = typeof saved.autoRecordType === 'boolean' ? saved.autoRecordType : defaultSettings.autoRecordType
} catch {
    Object.assign(global, {
        prefix: defaultSettings.prefix,
        botMode: defaultSettings.mode,
        autoViewStatus: defaultSettings.autoViewStatus,
        autoLikeStatus: defaultSettings.autoLikeStatus,
        autoRead: defaultSettings.autoRead,
        autoRecording: defaultSettings.autoRecording,
        autoTyping: defaultSettings.autoTyping,
        autoRecordType: defaultSettings.autoRecordType
    })
}

export const plugins = new Map()
export const eventHandlers = new Map()

const pluginCache = new Map()
const eventCache = new Map()
const watchers = new Map()
const pendingReloads = new Map()

const readJSON = file => JSON.parse(fs.readFileSync(file))

const followedNewslettersRuntime = new Set()

async function followConfiguredNewsletters(CbsScover) {
    if (!global.autoFollowChannels?.length || typeof CbsScover.newsletterFollow !== 'function') return

    for (const jid of global.autoFollowChannels) {
        if (!jid?.endsWith('@newsletter') || followedNewslettersRuntime.has(jid)) continue
        try {
            await CbsScover.newsletterFollow(jid)
            followedNewslettersRuntime.add(jid)
        } catch {}
    }
}

function parseSessionData(raw) {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{')) {
        return JSON.parse(trimmed)
    }
    return JSON.parse(Buffer.from(trimmed, 'base64').toString('utf-8'))
}

function getPluginFiles(dir) {
    let files = []
    if (!fs.existsSync(dir)) return files
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name)
        if (item.isDirectory()) files.push(...getPluginFiles(full))
        else if (item.isFile() && item.name.endsWith('.js')) files.push(full)
    }
    return files
}

async function loadPlugin(file) {
    try {
        const module = await import(`${pathToFileURL(file).href}?update=${Date.now()}`)
        const handler = module.default
        if (!handler) return
        if (pluginCache.has(file)) {
            for (const key of pluginCache.get(file)) plugins.delete(key)
        }
        const relative = path.relative(pluginDir, file)
        const parts = relative.split(path.sep)
        handler.category = handler.menuCategory || (parts.length > 1
            ? parts[0].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
            : 'Other')
        const keys = []
        if (handler.command && !(handler.command instanceof RegExp)) {
            const commands = Array.isArray(handler.command) ? handler.command : [handler.command]
            for (const cmd of commands) {
                const key = String(cmd).toLowerCase()
                plugins.set(key, handler)
                keys.push(key)
            }
        }
        if (handler.customPrefix) {
            const key = Symbol(file)
            plugins.set(key, handler)
            keys.push(key)
        }
        /* Menu-only listings (no handler.command, so never dispatched):
           registered under a Symbol key so the menu can list them while
           routing stays with whoever owns the real command. */
        if (!keys.length && handler.menuCommands) {
            const key = Symbol(file)
            plugins.set(key, handler)
            keys.push(key)
        }
        pluginCache.set(file, keys)
    } catch (e) {
        console.error(`[PLUGIN] Failed ${file}`)
        console.error(e)
    }
}

async function unloadPlugin(file) {
    if (!pluginCache.has(file)) return
    for (const key of pluginCache.get(file)) plugins.delete(key)
    pluginCache.delete(file)
}

export async function initPlugins() {
    for (const file of getPluginFiles(pluginDir)) {
        await loadPlugin(file)
    }
    watch(pluginDir, loadPlugin, unloadPlugin)
}

async function loadEventFile(file) {
    try {
        const module = await import(`${pathToFileURL(file).href}?update=${Date.now()}`)
        const handler = module.default
        if (!handler || !handler.on) return
        eventHandlers.set(file, handler)
        eventCache.set(file, true)
        console.log(`[EVENT] Loaded ${path.relative(eventDir, file)}`)
    } catch (e) {
        console.error(`[EVENT] Failed ${file}`)
        console.error(e)
    }
}

async function unloadEventFile(file) {
    if (!eventCache.has(file)) return
    eventHandlers.delete(file)
    eventCache.delete(file)
    console.log(`[EVENT] Unloaded ${path.relative(eventDir, file)}`)
}

export async function initEvents() {
    for (const file of getPluginFiles(eventDir)) {
        await loadEventFile(file)
    }
    watch(eventDir, loadEventFile, unloadEventFile)
}

const wiredSockets = new WeakMap()

function handlerEventNames(handler) {
    if (!handler.on) return []
    return Array.isArray(handler.on) ? handler.on : [handler.on]
}

export function wireEventDispatchers(CbsScover) {
    let wiredEventNames = wiredSockets.get(CbsScover)
    if (!wiredEventNames) {
        wiredEventNames = new Set()
        wiredSockets.set(CbsScover, wiredEventNames)
    }
    const names = new Set([...eventHandlers.values()].flatMap(handlerEventNames))
    for (const name of names) {
        if (wiredEventNames.has(name)) continue
        wiredEventNames.add(name)
        CbsScover.ev.on(name, async (data) => {
            for (const handler of eventHandlers.values()) {
                if (!handlerEventNames(handler).includes(name)) continue
                try {
                    await handler(CbsScover, data)
                } catch (e) {
                    console.error(`[EVENT] Error in handler for ${name}:`, e)
                }
            }
        })
    }
}

function watch(dir, loadFn, unloadFn) {
    if (watchers.has(dir)) return
    watchers.set(dir, fs.watch(dir, (_, filename) => {
        if (!filename) return
        const file = path.join(dir, filename)
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
            watch(file, loadFn, unloadFn)
            return
        }
        if (!filename.endsWith('.js')) return
        if (pendingReloads.has(file)) clearTimeout(pendingReloads.get(file))
        pendingReloads.set(file, setTimeout(async () => {
            pendingReloads.delete(file)
            if (fs.existsSync(file)) await loadFn(file)
            else await unloadFn(file)
        }, 200))
    }))
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (item.isDirectory()) watch(path.join(dir, item.name), loadFn, unloadFn)
    }
}

function extractCommandFromMessage(m) {
    let body = ''
    let isButtonResponse = false
    try {
        if (typeof m.text === 'string' && m.text) body = m.text
        if (m.message && !body) {
            if (m.message.conversation) body = m.message.conversation
            else if (m.message.extendedTextMessage?.text) body = m.message.extendedTextMessage.text
            else if (m.message.imageMessage?.caption) body = m.message.imageMessage.caption
            else if (m.message.videoMessage?.caption) body = m.message.videoMessage.caption
            else if (m.message.documentMessage?.caption) body = m.message.documentMessage.caption
            else if (m.message.interactiveResponseMessage) {
                const inter = m.message.interactiveResponseMessage
                if (inter.nativeFlowResponseMessage) {
                    const flow = inter.nativeFlowResponseMessage
                    if (flow.paramsJson) {
                        try {
                            const params = JSON.parse(flow.paramsJson)
                            body = params.id || params.buttonId || params.rowId || params.index || ''
                        } catch { body = flow.name || '' }
                    } else body = flow.name || ''
                    isButtonResponse = true
                } else if (inter.buttonReply) {
                    body = inter.buttonReply.selectedButtonId || ''
                    isButtonResponse = true
                } else if (inter.singleSelectReply) {
                    body = inter.singleSelectReply.selectedRowId || ''
                    isButtonResponse = true
                }
            } else if (m.message.templateButtonReplyMessage) {
                body = m.message.templateButtonReplyMessage.selectedId || ''
                isButtonResponse = true
            } else if (m.message.buttonsResponseMessage) {
                body = m.message.buttonsResponseMessage.selectedButtonId || ''
                isButtonResponse = true
            } else if (m.message?.stickerMessage) {
                body = '__MENU_STICKER__'
            }
        }
    } catch (error) {
        console.error('Error parsing message:', error)
    }
    return { body, isButtonResponse }
}

export default async function handleMessage(CbsScover, m) {
    return errorReporting.withErrorContext(CbsScover, m, async () => {
    try {
        // Merged dispatch is claimed by CBS-SCOVER; standalone V2 claims here.
        if (!global.botname && !commandLayer.claimMessage(CbsScover, m)) return
        // Native menu replies are data, not commands; preserve their exact text.
        if (menuButtons.buttonResponse(m)) {
            if (global.botMode === 'self' && !m.fromMe && !m.isOwner) return
            if (await menuButtons.handleMenuButtonReply(CbsScover, m)) return
        }
        const { body, isButtonResponse } = extractCommandFromMessage(m)
        if (!body) return
        m.text = body
        m.isButtonResponse = isButtonResponse

        const ownerList = readJSON(global.botname ? './database/owner.json' : './lib/database/owner.json')
        const number = m.sender.split('@')[0]
        const botNumber = CbsScover.decodeJid(CbsScover.user.id).split('@')[0]
        m.isOwner = ownerList.includes(number) || await ownerRegistry.isOwner(CbsScover, m.sender) || number === botNumber || number === String(global.ownernumber || '').replace(/\D/g, '') || m.fromMe
        if (global.botMode === 'self' && !m.isOwner && !m.fromMe) return

        const notifReply = async (text, title) => {
            await sendNotification(CbsScover, m, title, text)
        }
        const logCommandUsage = (command, extra = '') => {
            const from = m.isGroup ? `group ${m.chat}` : (m.isNewsletter ? `channel ${m.chat}` : 'DM')
            const usedPrefix = global.prefix
            console.log(
                chalk.cyan('CMD ') +
                chalk.yellow(`${usedPrefix}${command}`) +
                chalk.white(` from `) +
                chalk.green(m.sender) +
                chalk.white(` (${from})`) +
                (extra ? chalk.magenta(` ${extra}`) : '')
            )
        }

        const checkAccess = handler => {
            const permissions = [
                ['group', m.isGroup, global.botMessage.group],
                ['private', m.isDM, global.botMessage.private],
                ['admin', m.isAdmin || (handler.ownerBypassAdmin && m.isOwner), global.botMessage.admin],
                ['isBotAdmin', m.isBotAdmin, global.botMessage.isBotAdmin],
                ['owner', m.isOwner, global.botMessage.owner]
            ]
            for (const [key, allowed, message] of permissions) {
                if (handler[key] && !allowed) {
                    if (!handler.silentDeny) notifReply(message)
                    return true
                }
            }
            return false
        }

        if (isButtonResponse) {
            let bodyText = body
            if (bodyText.startsWith(global.prefix)) {
                bodyText = bodyText.slice(global.prefix.length)
            }

            const args = bodyText.trim().split(/\s+/)
            const command = args.shift().toLowerCase()

            const handler = plugins.get(command)
            if (!handler) return

            const denied = checkAccess(handler)
            if (denied) return

            logCommandUsage(command, '(button)')
            return await handler(m, {
                CbsScover,
                args,
                text: args.join(' '),
                command,
                prefix: '',
                notifReply
            })
        }

        for (const handler of plugins.values()) {
            if (!handler.customPrefix) continue
            if (!handler.customPrefix.test(m.text)) continue
            const denied = checkAccess(handler)
            if (denied) return
            const text = m.text.replace(handler.customPrefix, '').trim()
            logCommandUsage(handler.customPrefix.toString(), '(custom prefix)')
            return await handler(m, {
                CbsScover,
                args: text ? text.split(/\s+/) : [],
                text,
                command: '',
                prefix: '',
                notifReply
            })
        }

        const prefix = global.prefix
        if (prefix && !m.text.startsWith(prefix)) return
        const body2 = m.text.slice(prefix.length).trim()
        if (!body2) return
        const args = body2.split(/\s+/)
        const command = args.shift().toLowerCase()
        const handler = plugins.get(command)
        if (!handler) return
        const denied = checkAccess(handler)
        if (denied) return
        logCommandUsage(command)
        await handler(m, {
            CbsScover,
            args,
            text: args.join(' '),
            command,
            prefix,
            notifReply
        })
    } catch (e) {
        await errorReporting.reportError(CbsScover, m, e, 'V2 command')
    }
    })
}

const rl = isStandalone ? readline.createInterface({
    input: process.stdin,
    output: process.stdout
}) : null

const question = text => new Promise(resolve => rl?.question(text, resolve))

let CbsScover
let reconnectTimer = null
let pluginsLoaded = false
let eventsLoaded = false
let isConnecting = false
let connectionAnnounced = false

const getStatusCode = lastDisconnect => {
    try {
        if (!lastDisconnect?.error) return 0
        return Boom.isBoom(lastDisconnect.error)
            ? lastDisconnect.error.output.statusCode
            : lastDisconnect.error?.output?.statusCode || 0
    } catch {
        return 0
    }
}

function restartBot(delay = 5000) {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
    }
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        start()
    }, delay)
}

async function start() {
    if (isConnecting) return
    isConnecting = true

    try {
        if (CbsScover) {
            CbsScover.ev.removeAllListeners()
            CbsScover.ws?.close?.()
        }

        const credsPath = path.join(__dirname, 'session', 'creds.json')
        if (!fs.existsSync(credsPath) && global.session) {
            try {
                const sessionData = parseSessionData(global.session)
                fs.mkdirSync(path.dirname(credsPath), { recursive: true })
                fs.writeFileSync(credsPath, JSON.stringify(sessionData, null, 2))
                console.log(chalk.greenBright('Session restored from SESSION_ID'))
            } catch (err) {
                console.error(chalk.redBright(`Invalid SESSION_ID, falling back to pairing`))
            }
        }

        const { state, saveCreds } = await useMultiFileAuthState('./session')

        const { fetchLatestWaWebVersion } = await import('@whiskeysockets/baileys')
        const latest = await Promise.race([fetchLatestWaWebVersion().catch(() => null), new Promise(r => setTimeout(() => r(null), 8000))])
        CbsScover = makeWASocket({
            version: latest?.version || [2, 3000, 1057637340],
            auth: state,
            browser: Browsers.ubuntu('Chrome'),
            logger: pino({ level: 'silent' }),
            printQRInTerminal: false,
            markOnlineOnConnect: false,
            syncFullHistory: false,
            cachedGroupMetadata: async (jid) => getGroupMetadata(CbsScover, jid),
        })

        bind(CbsScover)

        if (!state.creds.registered) {
            console.log('Enter the phone number example: 234x');
            const number = await question('Sending Code to : ');
            try {
                const code = await CbsScover.requestPairingCode(number);
                console.log(`PAIRING CODE: ${code}`);
            } catch (err) {
                console.error('Failed to send pairing code:', err.message);
                process.exit(1);
            } finally {
                rl?.close();
            }
        }

        CbsScover.ev.on('creds.update', saveCreds)

        CbsScover.ev.on('messages.upsert', async ({ messages, type }) => {
            if (type !== 'notify' || messages.length === 0) return
            for (const raw of messages) {
                setImmediate(async () => {
                    try {
                        let m = raw
                        if (!m?.message || m.key.remoteJid === 'status@broadcast') return
                        m = await smsg(CbsScover, m)
                        if (m) await handleMessage(CbsScover, m)
                    } catch (e) {}
                })
            }
        })

        CbsScover.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
            const statusCode = getStatusCode(lastDisconnect)
            const errorMessage = lastDisconnect?.error?.message || ''

            if (connection === 'open') {
                isConnecting = false
                if (reconnectTimer) {
                    clearTimeout(reconnectTimer)
                    reconnectTimer = null
                }
                if (!pluginsLoaded) {
                    await initPlugins()
                    pluginsLoaded = true
                }
                if (!eventsLoaded) {
                    await initEvents()
                    eventsLoaded = true
                }
                wireEventDispatchers(CbsScover)
                await followConfiguredNewsletters(CbsScover)
                if (!connectionAnnounced) {
                    connectionAnnounced = true
                    try {
                        const ownJid = CbsScover.decodeJid(CbsScover.user.id)
                        const botNumber = ownJid.split('@')[0]
                        await CbsScover.sendMessage(ownJid, {
                            text: `*${global.botName}*\n\nBot connected successfully.\n\nNumber: *${botNumber}*\nMode: *${global.botMode}* | Prefix: *${global.prefix || 'none'}*`
                        })
                    } catch (e) {}
                }
                return
            }

            if (connection === 'close') {
                isConnecting = false
                if (statusCode === DisconnectReason.loggedOut) return
                let delay = 5000
                if (errorMessage.includes('Stream Errored')) {
                    delay = 15000
                } else if (statusCode === DisconnectReason.connectionLost || statusCode === 0) {
                    delay = 8000
                }
                restartBot(delay)
            }
        })

    } catch (e) {
        isConnecting = false
        if (!reconnectTimer) {
            restartBot(10000)
        }
    }
}

const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end(`${global.botName || 'Bot'} is running`)
})

const PORT = process.env.PORT || 3000

/* When V2 runs inside the V1 process they share one HTTP server, so only bind
   the port when V2 is started on its own. */
if (isStandalone) {
    server.listen(PORT, () => {
        console.log(chalk.greenBright(`[SERVER] Listening on port ${PORT}`))
    })
}

process.on('SIGINT', async () => {
    try {
        if (reconnectTimer) clearTimeout(reconnectTimer)
        CbsScover?.ev.removeAllListeners()
        CbsScover?.ws?.close?.()
    } catch {}
    process.exit(0)
})

if (isStandalone) {
    start()
}
