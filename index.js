const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    delay,
    downloadMediaMessage,
    fetchLatestBaileysVersion,
    Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');

const messageStore = new Map();
const phoneNumber = "263776752205"; // <-- PUT YOUR NUMBER HERE (e.g. 263771234567)

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('/tmp/bot/auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: Browsers.ubuntu('Chrome')
    });

    let pairingRequested = false;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        // Request Pairing Code only once socket is connecting/open
        if ((connection === 'connecting' || !!update.qr) && !sock.authState.creds.registered && !pairingRequested) {
            pairingRequested = true;
            await delay(3000);
            try {
                const code = await sock.requestPairingCode(phoneNumber);
                console.log(`\n==============================`);
                console.log(`YOUR PAIRING CODE: ${code}`);
                console.log(`==============================\n`);
            } catch (err) {
                console.log('Pairing error, retrying...', err.message);
                pairingRequested = false;
            }
        }

        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) {
                await delay(3000);
                startBot();
            }
        } else if (connection === 'open') {
            console.log('ALL-IN-ONE BOT ACTIVE!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
            if (!msg.message) continue;

            const remoteJid = msg.key.remoteJid;
            const myJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';

            // 1. AUTO-VIEW & AUTO-SAVE STATUSES TO YOUR DM
            if (remoteJid === 'status@broadcast') {
                await sock.readMessages([msg.key]);
                if (msg.key.fromMe) continue;

                const poster = msg.key.participant;
                const posterNum = poster.split('@')[0];
                const statusHeader = `*📲 Status Saved*\n*From:* @${posterNum}\n\n`;

                try {
                    if (msg.message.imageMessage) {
                        const buffer = await downloadMediaMessage(msg, 'buffer', {});
                        await sock.sendMessage(myJid, {
                            image: buffer,
                            caption: statusHeader + (msg.message.imageMessage.caption || ''),
                            mentions: [poster]
                        });
                    } else if (msg.message.videoMessage) {
                        const buffer = await downloadMediaMessage(msg, 'buffer', {});
                        await sock.sendMessage(myJid, {
                            video: buffer,
                            caption: statusHeader + (msg.message.videoMessage.caption || ''),
                            mentions: [poster]
                        });
                    } else if (msg.message.extendedTextMessage?.text || msg.message.conversation) {
                        const statusText = msg.message.extendedTextMessage?.text || msg.message.conversation;
                        await sock.sendMessage(myJid, {
                            text: statusHeader + statusText,
                            mentions: [poster]
                        });
                    }
                } catch (err) {}
                continue;
            }

            // 2. AUTO-SAVE VIEW-ONCE (1x) PHOTOS & VIDEOS TO YOUR DM
            const viewOnceMsg =
                msg.message?.viewOnceMessageV2?.message ||
                msg.message?.viewOnceMessage?.message ||
                msg.message?.viewOnceMessageV2Extension?.message;

            if (viewOnceMsg && !msg.key.fromMe) {
                const sender = msg.key.participant || remoteJid;
                const senderNum = sender.split('@')[0];
                const caption = `*👁️ View-Once Saved*\n*From:* @${senderNum}\n\n`;
                const unwrappedMsg = { key: msg.key, message: viewOnceMsg };

                if (viewOnceMsg.imageMessage) {
                    const buffer = await downloadMediaMessage(unwrappedMsg, 'buffer', {});
                    await sock.sendMessage(myJid, {
                        image: buffer,
                        caption: caption + (viewOnceMsg.imageMessage.caption || ''),
                        mentions: [sender]
                    });
                } else if (viewOnceMsg.videoMessage) {
                    const buffer = await downloadMediaMessage(unwrappedMsg, 'buffer', {});
                    await sock.sendMessage(myJid, {
                        video: buffer,
                        caption: caption + (viewOnceMsg.videoMessage.caption || ''),
                        mentions: [sender]
                    });
                }
            }

            // 3. ANTI-DELETE (RECOVER TEXT, IMAGES, VIDEOS & VOICE NOTES)
            const protocolMsg = msg.message?.protocolMessage;
            if (protocolMsg && protocolMsg.type === 0) {
                const cachedMsg = messageStore.get(protocolMsg.key.id);

                if (cachedMsg && !cachedMsg.key.fromMe) {
                    const sender = cachedMsg.key.participant || cachedMsg.key.remoteJid;
                    const senderNum = sender.split('@')[0];
                    const where = remoteJid.endsWith('@g.us') ? `Group (${remoteJid})` : 'Private Chat';
                    const header = `*🗑️ Deleted Message Recovered*\n*From:* @${senderNum}\n*Where:* ${where}\n\n`;

                    const text =
                        cachedMsg.message?.conversation ||
                        cachedMsg.message?.extendedTextMessage?.text ||
                        cachedMsg.message?.imageMessage?.caption ||
                        cachedMsg.message?.videoMessage?.caption ||
                        '';

                    if (cachedMsg.message?.imageMessage) {
                        const buffer = await downloadMediaMessage(cachedMsg, 'buffer', {});
                        await sock.sendMessage(myJid, { image: buffer, caption: header + text, mentions: [sender] });
                    } else if (cachedMsg.message?.videoMessage) {
                        const buffer = await downloadMediaMessage(cachedMsg, 'buffer', {});
                        await sock.sendMessage(myJid, { video: buffer, caption: header + text, mentions: [sender] });
                    } else if (cachedMsg.message?.audioMessage) {
                        const buffer = await downloadMediaMessage(cachedMsg, 'buffer', {});
                        await sock.sendMessage(myJid, { text: header + '*(Voice Note / Audio)*', mentions: [sender] });
                        await sock.sendMessage(myJid, { audio: buffer, mimetype: 'audio/mp4', ptt: cachedMsg.message.audioMessage.ptt });
                    } else if (text) {
                        await sock.sendMessage(myJid, { text: header + `*Message:* ${text}`, mentions: [sender] });
                    }
                }
                continue;
            }

            // Cache incoming messages for Anti-Delete
            if (!msg.key.fromMe) {
                messageStore.set(msg.key.id, msg);
                if (messageStore.size > 1000) {
                    messageStore.delete(messageStore.keys().next().value);
                }
            }

            // 4. NON-BLOCKING AUTO GHOST TYPING (Private chats only)
            if (!msg.key.fromMe && !remoteJid.endsWith('@g.us')) {
                (async () => {
                    await sock.sendPresenceUpdate('composing', remoteJid);
                    await delay(10000);
                    await sock.sendPresenceUpdate('paused', remoteJid);
                })();
            }
        }
    });
}

startBot();
    
