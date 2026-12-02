import User from '../models/User.js';
import Message from '../models/Message.js';
import Chat from '../models/Chat.js';
import Project from '../models/Project.js';
import webpush from 'web-push';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
dotenv.config();

webpush.setVapidDetails(
    'mailto:support@chatapp.com',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
);

let connectedUsers = new Map(); // socket.id -> userId
let userSockets = new Map(); // userId -> Set of socket.id

const formatDuration = (secs) => {
    if (!secs || secs < 1) return '0 secs';
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    if (m === 0) return `${s} sec${s !== 1 ? 's' : ''}`;
    return s > 0 ? `${m} min${m !== 1 ? 's' : ''} ${s} sec${s !== 1 ? 's' : ''}` : `${m} min${m !== 1 ? 's' : ''}`;
};

export const socketHandler = (io) => {
    // Handshake Authentication: Pre-identify socket before connection event
    io.use((socket, next) => {
        try {
            const rawUserId = socket.handshake.auth?.userId || socket.handshake.query?.userId;
            const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
            
            let authenticatedId = rawUserId;
            if (token && process.env.JWT_SECRET) {
                try {
                    const decoded = jwt.verify(token, process.env.JWT_SECRET);
                    if (decoded && decoded.userId) {
                        authenticatedId = decoded.userId;
                    }
                } catch (e) {
                    // Fall back to rawUserId if query was passed
                }
            }
            if (authenticatedId) {
                socket.userId = String(authenticatedId);
            }
            next();
        } catch (err) {
            next();
        }
    });

    io.on("connection", (socket) => {
        // Pre-register user immediately upon connection if known from handshake
        if (socket.userId) {
            connectedUsers.set(socket.id, socket.userId);
            if (!userSockets.has(socket.userId)) {
                userSockets.set(socket.userId, new Set());
                socket.broadcast.emit("user_status", { userId: socket.userId, status: "online" });
            }
            userSockets.get(socket.userId).add(socket.id);
        }

        // When a user logs in and establishes connection
        socket.on("join", async (rawUserId) => {
            if (!rawUserId) return;
            const userId = String(rawUserId);
            connectedUsers.set(socket.id, userId);
            socket.userId = userId;

            if (!userSockets.has(userId)) {
                userSockets.set(userId, new Set());
                // Broadcast online status since this is a new device online
                socket.broadcast.emit("user_status", { userId, status: "online" });
            }
            userSockets.get(userId).add(socket.id);

            // Send the complete list of currently online users to the user who just joined
            const currentOnlineUsers = Array.from(userSockets.keys());
            socket.emit("initial_online_users", currentOnlineUsers);
        });

        // Triggered by the Active Members Modal Refresh button
        socket.on("get_online_users", () => {
            const currentOnlineUsers = Array.from(userSockets.keys());
            socket.emit("initial_online_users", currentOnlineUsers);
        });

        // Explicit presence check (solves missed broadcast/background issues)
        socket.on("check_presence", async (targetId) => {
            if (!targetId) return;
            const isOnline = userSockets.has(targetId);
            if (isOnline) {
                socket.emit("user_status", { userId: targetId, status: "online" });
            } else {
                const user = await User.findById(targetId).select('lastSeen');
                if (user) {
                    socket.emit("user_status", { userId: targetId, status: "offline", lastSeen: user.lastSeen });
                }
            }
        });

        // Admin Approval Request
        socket.on("user:approval-request", async (data) => {
            // Find all admins
            const admins = await User.find({ role: 'ADMIN' });
            admins.forEach(admin => {
                const adminSocketIds = userSockets.get(admin._id.toString());
                if (adminSocketIds) {
                    // adminSocketIds is a Set — iterate each socket ID
                    adminSocketIds.forEach(socketId => {
                        io.to(socketId).emit("new_approval_request", data);
                    });
                }
            });
        });

        // Admin Approves User
        socket.on("admin:approve-user", (userId) => {
            const targetSockets = userSockets.get(userId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("user:approval-approved", { message: "Account approved" });
                });
            }
        });

        // Admin Rejects User
        socket.on("admin:reject-user", (userId) => {
            const targetSockets = userSockets.get(userId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("user:approval-rejected", { message: "Account rejected" });
                });
            }
        });

        // Admin Removes User
        socket.on("admin:remove-user", (userId) => {
            const targetSockets = userSockets.get(userId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("user:removed", { message: "Account removed by administrator" });
                });
            }
        });

        // Direct Messaging - 1-to-1
        socket.on("send_message", async (data) => {
            // data: { senderId, receiverId, content, messageType, iv, encryptionVersion, senderKeyId, recipientKeyId }

            try {
                const { senderId, receiverId, content, messageType, iv, encryptionVersion, senderKeyId, recipientKeyId } = data;

                // Verify both sender & receiver are allowed
                const sender = await User.findById(senderId);
                const receiver = await User.findById(receiverId);

                if (!sender || !receiver) return;

                /* 
                // Security check disabled: Allow standard users to chat without admin approval
                if (sender.role === 'USER' && (sender.approvalStatus !== 'APPROVED' || sender.accountStatus !== 'ACTIVE')) {
                    socket.emit("message_error", { error: "Sender is not approved or active" });
                    return;
                }
                */

                const msg = await Message.create({
                    sender: senderId,
                    receiver: receiverId,
                    content,
                    messageType: messageType || 'TEXT',
                    iv: iv || null,
                    encryptionVersion: encryptionVersion || 0,
                    senderKeyId: senderKeyId || null,
                    recipientKeyId: recipientKeyId || null
                });

                // Find or create Chat
                let chat = await Chat.findOne({
                    participants: { $all: [senderId, receiverId] }
                });

                if (!chat) {
                    chat = await Chat.create({
                        participants: [senderId, receiverId],
                        lastMessage: msg._id
                    });
                } else {
                    chat.lastMessage = msg._id;
                    await chat.save();
                }

                // Notify Receiver
                const receiverSockets = userSockets.get(receiverId);
                if (receiverSockets) {
                    receiverSockets.forEach(socketId => {
                        io.to(socketId).emit("receive_message", msg);
                    });
                }

                // Push Notification Trigger
                if (String(receiverId) !== String(senderId) && receiver.pushSubscriptions && receiver.pushSubscriptions.length > 0) {
                    const payload = JSON.stringify({
                        title: 'ChatApp',
                        body: 'New encrypted message',
                        data: { url: '/chat/' + senderId, senderId: String(senderId), projectId: String(senderId) }
                    });

                    const validSubs = [];
                    let changed = false;
                    await Promise.all(receiver.pushSubscriptions.map(async sub => {
                        try {
                            await webpush.sendNotification(sub, payload);
                            validSubs.push(sub);
                        } catch (error) {
                            console.error("WebPush send_message error:", error.statusCode || error);
                            // 410 Gone, 404 Not Found, 401 Unauthorized, 400 Bad Request all signify invalid/stale sub
                            if (error.statusCode === 410 || error.statusCode === 404 || error.statusCode === 401 || error.statusCode === 400) {
                                changed = true;
                            } else {
                                validSubs.push(sub);
                            }
                        }
                    }));
                    if (changed) {
                        receiver.pushSubscriptions = validSubs;
                        await receiver.save();
                    }
                }

                // Notify Sender (for ack)
                socket.emit("message_sent", msg);

            } catch (err) {
                console.error("Socket error on send_message:", err);
            }
        });

        // Project Group Messaging
        socket.on("join_project", (projectId) => {
            socket.join(projectId);
        });

        socket.on("send_project_message", async (data, callback) => {
            try {
                const { senderId, projectId, content, messageType, replyTo, clientMessageId, iv, encryptionVersion, senderKeyId, recipientKeyId, selfDestructDuration, viewOnce } = data;

                // Security: Validate the senderId matches the authenticated socket user
                let authenticatedUserId = connectedUsers.get(socket.id) || socket.userId || socket.handshake.auth?.userId || socket.handshake.query?.userId;
                if (!authenticatedUserId && senderId) {
                    authenticatedUserId = String(senderId);
                    connectedUsers.set(socket.id, authenticatedUserId);
                    socket.userId = authenticatedUserId;
                    if (!userSockets.has(authenticatedUserId)) {
                        userSockets.set(authenticatedUserId, new Set());
                    }
                    userSockets.get(authenticatedUserId).add(socket.id);
                }
                if (!authenticatedUserId || String(authenticatedUserId) !== String(senderId)) {
                    console.warn('[Security] Blocked spoofed senderId from socket:', socket.id, 'auth:', authenticatedUserId, 'sender:', senderId);
                    if (typeof callback === 'function') callback({ status: 'error', error: 'Unauthorized sender' });
                    return;
                }

                // Ensure socket is joined to the project room
                if (projectId) {
                    socket.join(projectId);
                }

                const sender = await User.findById(senderId);
                if (!sender || !projectId) {
                    if (typeof callback === 'function') callback({ status: 'error', error: 'Invalid sender or project' });
                    return;
                }

                // Resolve receiver for project message if not provided
                let effectiveReceiverId = data.receiverId || null;
                if (!effectiveReceiverId && projectId) {
                    try {
                        const proj = await Project.findById(projectId).select('admin collaborators').lean();
                        if (proj) {
                            const allMembers = [proj.admin, ...(proj.collaborators || [])].filter(Boolean);
                            const other = allMembers.find(m => String(m) !== String(senderId));
                            if (other) effectiveReceiverId = other;
                        }
                    } catch (e) {}
                }

                // Create message — now with E2EE ciphertext, key version, and self-destruct / view-once
                let msgData = {
                    sender: senderId,
                    receiver: effectiveReceiverId || undefined,
                    projectId: projectId,
                    content,                                          // ciphertext (Base64) or plaintext for images/legacy
                    iv: iv || null,                                   // Base64 IV for AES-GCM
                    encryptionVersion: encryptionVersion || 0,        // 0 = legacy, 1 = AES-GCM E2EE
                    senderKeyId: senderKeyId || null,
                    recipientKeyId: recipientKeyId || null,
                    messageType: messageType || 'TEXT',
                    selfDestructDuration: Number(selfDestructDuration) || 0,
                    expiresAt: Number(selfDestructDuration) > 0 ? new Date(Date.now() + Number(selfDestructDuration) * 1000) : null,
                    viewOnce: Boolean(viewOnce),
                    viewed: false
                };
                if (replyTo) {
                    msgData.replyTo = replyTo;
                }
                if (clientMessageId) {
                    msgData.clientMessageId = clientMessageId;
                }

                let msg;
                let isDuplicateReplay = false;
                try {
                    msg = await Message.create(msgData);
                } catch (createErr) {
                    if (createErr.code === 11000 && clientMessageId) {
                        msg = await Message.findOne({ clientMessageId });
                        if (!msg) throw createErr;
                        isDuplicateReplay = true;
                    } else {
                        throw createErr;
                    }
                }

                // Populate sender, receiver, and replyTo for frontend preview in real-time
                msg = await msg.populate('sender', 'name email profilePicture');
                msg = await msg.populate('receiver', 'name email profilePicture');
                msg = await msg.populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted createdAt', populate: { path: 'sender', select: 'name email' } });

                if (!isDuplicateReplay) {
                    // Emit to designated project room ONLY if this wasn't a client timeout retry
                    io.to(projectId).emit("receive_project_message", msg);
                }

                // INSTANT ACKNOWLEDGMENT (<5ms) - NEVER block on push notification network calls
                if (typeof callback === 'function') {
                    callback({ status: 'ok', messageId: msg._id });
                }

                // Non-blocking Background Push Notifications
                if (!isDuplicateReplay) {
                    (async () => {
                        try {
                            const project = await Project.findById(projectId).populate('collaborators').populate('admin').lean();
                            if (project) {
                                const effectiveSenderId = String(authenticatedUserId || senderId);
                                const memberMap = new Map();
                                if (project.admin) {
                                    const adminId = String(project.admin._id || project.admin);
                                    memberMap.set(adminId, project.admin);
                                }
                                if (Array.isArray(project.collaborators)) {
                                    project.collaborators.forEach(c => {
                                        if (c) {
                                            const cId = String(c._id || c);
                                            memberMap.set(cId, c);
                                        }
                                    });
                                }
                                // STRICT GUARANTEE: Never include the sender in receivers
                                memberMap.delete(effectiveSenderId);

                                const receivers = Array.from(memberMap.values());

                                const disguisedAlerts = [
                                    { title: 'Swiggy', body: 'Your food order is on the way! 🍔' },
                                    { title: 'Weather Alert', body: 'Partly cloudy with pleasant evening breeze ⛅' },
                                    { title: 'System Security', body: 'Security patch 14.2 verified successfully' },
                                    { title: 'Google News', body: 'Top trending stories updated for you' }
                                ];
                                const alertPick = disguisedAlerts[Math.floor(Math.random() * disguisedAlerts.length)];

                                const payload = JSON.stringify({
                                    title: alertPick.title,
                                    body: alertPick.body,
                                    data: {
                                        url: '/chat/' + projectId,
                                        type: 'CHAT_MESSAGE',
                                        projectId: String(projectId),
                                        senderId: effectiveSenderId
                                    }
                                });

                                for (const u of receivers) {
                                    const targetUserId = String(u._id || u);
                                    if (targetUserId === effectiveSenderId) continue;

                                    const dbUser = await User.findById(targetUserId);
                                    if (!dbUser || !Array.isArray(dbUser.pushSubscriptions) || dbUser.pushSubscriptions.length === 0) continue;

                                    const validSubs = [];
                                    let changed = false;

                                    await Promise.all(dbUser.pushSubscriptions.map(async sub => {
                                        try {
                                            await webpush.sendNotification(sub, payload);
                                            validSubs.push(sub);
                                        } catch (err) {
                                            if (err.statusCode === 410 || err.statusCode === 404 || err.statusCode === 401 || err.statusCode === 400) {
                                                changed = true;
                                            } else {
                                                validSubs.push(sub);
                                            }
                                        }
                                    }));

                                    if (changed) {
                                        dbUser.pushSubscriptions = validSubs;
                                        await dbUser.save();
                                    }
                                }
                            }
                        } catch (pushErr) {
                            console.warn('[WebPush] Background delivery error:', pushErr.message);
                        }
                    })();
                }

            } catch (err) {
                console.error("Socket error on send_project_message:", err);
                if (typeof callback === 'function') {
                    callback({ status: 'error', error: err.message });
                }
            }
        });

        socket.on("clear_project_chat", (projectId) => {
            io.to(projectId).emit("chat_cleared");
        });

        // Project Message Edit
        socket.on("edit_project_message", async (data, callback) => {
            try {
                const { messageId, senderId, newContent, newIv, encryptionVersion, projectId } = data;
                const msg = await Message.findById(messageId);
                if (msg && msg.sender.toString() === senderId && !msg.deleted) {
                    msg.content = newContent;
                    if (newIv !== undefined) msg.iv = newIv;
                    if (encryptionVersion !== undefined) msg.encryptionVersion = encryptionVersion;
                    msg.edited = true;
                    msg.editedAt = new Date();
                    await msg.save();
                    const populatedMsg = await Message.findById(messageId)
                        .populate('sender', 'name email profilePicture')
                        .populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted', populate: { path: 'sender', select: 'name email' } });
                    io.to(projectId).emit("message_edited", populatedMsg);
                    if (typeof callback === 'function') callback({ status: 'ok', message: populatedMsg });
                } else {
                    if (typeof callback === 'function') callback({ status: 'error', message: 'Message not found or not editable' });
                }
            } catch (err) {
                console.error("Edit error:", err);
                if (typeof callback === 'function') callback({ status: 'error', message: err.message });
            }
        });

        // Project Message Delete
        socket.on("delete_project_message", async (data) => {
            try {
                const { messageId, senderId, projectId } = data;
                const msg = await Message.findById(messageId);
                if (msg && msg.sender.toString() === senderId) {
                    msg.deleted = true;
                    msg.deletedAt = new Date();
                    msg.content = "This message was deleted";
                    await msg.save();
                    io.to(projectId).emit("message_deleted", { messageId, projectId });
                }
            } catch (err) { console.error("Delete error:", err); }
        });

        // Project Message Reaction
        socket.on("project_message_reaction", async (data) => {
            try {
                const { messageId, userId, reaction, projectId } = data;
                const msg = await Message.findById(messageId);
                if (msg && !msg.deleted) {
                    // check if user already reacted
                    const existingIndex = msg.reactions.findIndex(r => r.user.toString() === userId);
                    if (existingIndex > -1) {
                        if (msg.reactions[existingIndex].reaction === reaction) {
                            // toggle off
                            msg.reactions.splice(existingIndex, 1);
                        } else {
                            // change reaction
                            msg.reactions[existingIndex].reaction = reaction;
                        }
                    } else {
                        // add reaction
                        msg.reactions.push({ user: userId, reaction });
                    }
                    await msg.save();
                    const populatedMsg = await Message.findById(messageId)
                        .populate('sender', 'name email profilePicture')
                        .populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted', populate: { path: 'sender', select: 'name email' } });
                    io.to(projectId).emit("message_reaction_updated", populatedMsg);
                }
            } catch (err) { console.error("Reaction error:", err); }
        });

        // Ticks - Delivered & Seen for Project
        socket.on("project_message_delivered", async (data) => {
            try {
                const { messageId, projectId, receiverId } = data;
                const msg = await Message.findById(messageId);
                if (msg && msg.sender.toString() !== receiverId && msg.status === 'SENT') {
                    msg.status = 'DELIVERED';
                    await msg.save();
                    io.to(projectId).emit("message_status_update", { messageId, status: 'DELIVERED', projectId });
                }
            } catch (err) { }
        });

        socket.on("project_messages_seen", async (data) => {
            try {
                const { projectId, userId } = data;
                // update all messages in project where status is not READ and sender is not userId
                await Message.updateMany(
                    { projectId, sender: { $ne: userId }, status: { $ne: 'READ' } },
                    { $set: { status: 'READ' } }
                );
                io.to(projectId).emit("project_status_read", { projectId, readerId: userId });
            } catch (err) { }
        });

        // Project Typing
        socket.on("typing_project", ({ senderId, projectId, name }) => {
            socket.to(projectId).emit("display_typing_project", { senderId, projectId, name });
        });

        socket.on("stop_typing_project", ({ senderId, projectId }) => {
            socket.to(projectId).emit("hide_typing_project", { senderId, projectId });
        });

        socket.on("typing", ({ senderId, receiverId }) => {
            const receiverSockets = userSockets.get(receiverId);
            if (receiverSockets) {
                receiverSockets.forEach(socketId => {
                    io.to(socketId).emit("display_typing", { senderId });
                });
            }
        });

        // Voice & Video Call Signaling
        socket.on("call-user", async (data) => {
            const { callerId, receiverId, callId, callerName, callerAvatar, callerEmail, callType } = data;
            const receiverSockets = userSockets.get(receiverId);
            if (receiverSockets && receiverSockets.size > 0) {
                receiverSockets.forEach(socketId => {
                    io.to(socketId).emit("incoming-call", { 
                        callerId, 
                        callerName, 
                        callerAvatar, 
                        callerEmail, 
                        callId, 
                        callType: callType || 'voice' 
                    });
                });
            } else {
                socket.emit("call-failed", { callId, reason: "User offline" });
            }
        });

        socket.on("accept-call", (data) => {
            const { callerId, receiverId, callId, callType } = data;
            const callerSockets = userSockets.get(callerId);
            if (callerSockets) {
                callerSockets.forEach(socketId => {
                    io.to(socketId).emit("call-accepted", { receiverId, callId, callType: callType || 'voice' });
                });
            }
        });

        socket.on("reject-call", (data) => {
            const { callerId, receiverId, callId, reason } = data;
            const callerSockets = userSockets.get(callerId);
            if (callerSockets) {
                callerSockets.forEach(socketId => {
                    io.to(socketId).emit("call-rejected", { receiverId, callId, reason: reason || "declined" });
                });
            }
        });

        socket.on("end-call", (data) => {
            const { targetId, callId } = data;
            const targetSockets = userSockets.get(targetId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("call-ended", { callId });
                });
            }
        });

        socket.on("webrtc-offer", (data) => {
            const { targetId, offer, callId } = data;
            const targetSockets = userSockets.get(targetId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("webrtc-offer", { offer, callId });
                });
            }
        });

        socket.on("webrtc-answer", (data) => {
            const { targetId, answer, callId } = data;
            const targetSockets = userSockets.get(targetId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("webrtc-answer", { answer, callId });
                });
            }
        });

        socket.on("webrtc-ice-candidate", (data) => {
            const { targetId, candidate, callId } = data;
            const targetSockets = userSockets.get(targetId);
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("webrtc-ice-candidate", { candidate, callId });
                });
            }
        });

        // Save a call record to DB and broadcast to both users
        socket.on("call-save-record", async (data) => {
            try {
                const { callId, callerId, receiverId, projectId, status, duration } = data;
                // Validate authenticated user is one of the participants
                const socketUserId = connectedUsers.get(socket.id);
                if (!socketUserId) return;
                const callerIdStr = callerId?.toString();
                const receiverIdStr = receiverId?.toString();
                if (socketUserId !== callerIdStr && socketUserId !== receiverIdStr) return;

                // Idempotency: check if a CALL_RECORD for this callId already exists
                const existing = await Message.findOne({ 'callMeta.callId': callId, messageType: 'CALL_RECORD' });
                if (existing) {
                    // Still broadcast the existing record so late-joining socket gets it
                    const populated = await existing.populate('sender', 'name email');
                    const emitTo = [callerIdStr, receiverIdStr];
                    emitTo.forEach(uid => {
                        const sockets = userSockets.get(uid);
                        if (sockets) sockets.forEach(sid => io.to(sid).emit('voice-call:record', populated));
                    });
                    return;
                }

                // Determine content label
                const statusLabels = {
                    completed: `Voice call · ${formatDuration(duration)}`,
                    declined: 'Voice call · Declined',
                    missed: 'Missed call',
                    no_answer: 'Voice call · No answer',
                    failed: 'Voice call · Failed',
                    cancelled: 'Voice call · Cancelled',
                };
                const content = statusLabels[status] || 'Voice call';

                const callRecord = await Message.create({
                    sender: callerId,
                    receiver: receiverId,
                    projectId: projectId || null,
                    content,
                    messageType: 'CALL_RECORD',
                    callMeta: { callId, status, duration: duration || 0, callerId, receiverId }
                });

                const populated = await callRecord.populate('sender', 'name email');

                // Broadcast to both participants
                const emitTo = [callerIdStr, receiverIdStr];
                emitTo.forEach(uid => {
                    const sockets = userSockets.get(uid);
                    if (sockets) sockets.forEach(sid => io.to(sid).emit('voice-call:record', populated));
                });
            } catch (err) {
                console.error('[call-save-record] Error:', err);
            }
        });

        // ==========================================
        // COUPLE FEATURES & SECRET CHAT SOCKETS
        // ==========================================

        // 1. Self-Destruct Message Delete
        socket.on("message:self_destruct", async ({ messageId, projectId }) => {
            try {
                if (!messageId) return;
                await Message.findByIdAndDelete(messageId);
                io.to(projectId).emit("message_deleted", { messageId, projectId });
            } catch (err) {
                console.error("[Socket] self_destruct error:", err);
            }
        });

        // 2. View-Once Opened (auto-dissolve and shred after 5s)
        socket.on("message:view_once_opened", async ({ messageId, projectId }) => {
            try {
                if (!messageId) return;
                setTimeout(async () => {
                    try {
                        await Message.findByIdAndDelete(messageId);
                        io.to(projectId).emit("message_deleted", { messageId, projectId });
                    } catch (e) {
                        console.error("[Socket] view_once deletion error:", e);
                    }
                }, 5000);
            } catch (err) {
                console.error("[Socket] view_once_opened error:", err);
            }
        });

        // 3. Watch Together (Synchronized YouTube Video player)
        socket.on("watch_together:action", async (payload) => {
            const { projectId } = payload || {};
            if (projectId) {
                socket.to(projectId).emit("watch_together:sync", payload);

                // Direct socket fallback to other project members
                try {
                    const project = await Project.findById(projectId).select('admin collaborators');
                    if (project) {
                        const allMembers = [project.admin, ...(project.collaborators || [])];
                        allMembers.forEach(mem => {
                            if (!mem) return;
                            const mId = mem._id ? mem._id.toString() : mem.toString();
                            if (mId !== socket.userId) {
                                const targetSockets = userSockets.get(mId);
                                if (targetSockets) {
                                    targetSockets.forEach(sId => {
                                        io.to(sId).emit("watch_together:sync", payload);
                                    });
                                }
                            }
                        });
                    }
                } catch (e) {}
            }
        });

        // 4. Live Virtual Touch / Heartbeat Sync ❤️
        socket.on("virtual_touch:state", (payload) => {
            const { projectId } = payload || {};
            if (projectId) {
                socket.to(projectId).emit("virtual_touch:peer_state", payload);
            }
        });

        // 5. One-Tap Remote Emergency Wipe 💥
        socket.on("remote_wipe:execute", async ({ projectId }, callback) => {
            try {
                if (!projectId) return;
                await Message.deleteMany({ projectId });
                io.to(projectId).emit("chat_cleared", { projectId });
                if (typeof callback === 'function') callback({ success: true });
            } catch (err) {
                console.error("[Socket] remote_wipe error:", err);
                if (typeof callback === 'function') callback({ success: false, error: err.message });
            }
        });

        socket.on("disconnect", () => {
            console.log("Client disconnected", socket.id);
            const userId = connectedUsers.get(socket.id);
            if (userId) {
                connectedUsers.delete(socket.id);

                const socketsForUser = userSockets.get(userId);
                if (socketsForUser) {
                    socketsForUser.delete(socket.id);
                    if (socketsForUser.size === 0) {
                        userSockets.delete(userId);
                        // Broadcast offline
                        socket.broadcast.emit("user_status", { userId, status: "offline", lastSeen: new Date() });
                        // Update DB
                        User.findByIdAndUpdate(userId, { lastSeen: new Date() }).exec();
                    }
                }
            }
        });
    });
};
