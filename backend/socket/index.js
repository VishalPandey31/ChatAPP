import User from '../models/User.js';
import Message from '../models/Message.js';
import Chat from '../models/Chat.js';
import Project from '../models/Project.js';
import mongoose from 'mongoose';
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
const projectMembershipCache = new Map(); // `${projectId}:${userId}` -> { allowed, ts }
const peerRelationshipCache = new Map(); // `${minId}:${maxId}` -> { allowed, ts }

async function arePeers(userA, userB) {
    if (!userA || !userB) return false;
    const a = String(userA);
    const b = String(userB);
    if (a === b) return true;
    if (!mongoose.Types.ObjectId.isValid(a) || !mongoose.Types.ObjectId.isValid(b)) return false;
    const cacheKey = a < b ? `${a}:${b}` : `${b}:${a}`;
    const cached = peerRelationshipCache.get(cacheKey);
    if (cached && cached.allowed && (Date.now() - cached.ts < 15000)) {
        return true;
    }
    try {
        const [sharedProject, sharedChat] = await Promise.all([
            Project.exists({
                $and: [
                    { $or: [{ admin: a }, { collaborators: a }] },
                    { $or: [{ admin: b }, { collaborators: b }] }
                ]
            }),
            Chat.exists({ participants: { $all: [a, b] } })
        ]);
        const allowed = Boolean(sharedProject || sharedChat);
        if (allowed) {
            peerRelationshipCache.set(cacheKey, { allowed: true, ts: Date.now() });
        } else {
            peerRelationshipCache.delete(cacheKey);
        }
        return allowed;
    } catch (e) {
        return false;
    }
}

async function isProjectMember(projectId, userId) {
    if (!projectId || !userId) return false;
    const pid = String(projectId);
    const uid = String(userId);
    if (!mongoose.Types.ObjectId.isValid(pid) || !mongoose.Types.ObjectId.isValid(uid)) {
        return false;
    }

    const cacheKey = `${pid}:${uid}`;
    const cached = projectMembershipCache.get(cacheKey);
    if (cached && cached.allowed && (Date.now() - cached.ts < 15000)) {
        return true;
    }

    try {
        const exists = await Project.exists({
            _id: pid,
            $or: [{ admin: uid }, { collaborators: uid }]
        });
        const allowed = Boolean(exists);
        if (allowed) {
            projectMembershipCache.set(cacheKey, { allowed: true, ts: Date.now() });
        } else {
            projectMembershipCache.delete(cacheKey);
        }
        return allowed;
    } catch (e) {
        return false;
    }
}

const formatDuration = (secs) => {
    if (!secs || secs < 1) return '0 secs';
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    if (m === 0) return `${s} sec${s !== 1 ? 's' : ''}`;
    return s > 0 ? `${m} min${m !== 1 ? 's' : ''} ${s} sec${s !== 1 ? 's' : ''}` : `${m} min${m !== 1 ? 's' : ''}`;
};

export const socketHandler = (io) => {
    // Strict JWT Handshake Authentication: Reject any unauthenticated or removed sockets
    io.use(async (socket, next) => {
        try {
            if (!process.env.JWT_SECRET) {
                return next(new Error('Server configuration error'));
            }

            let token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
            if (!token && typeof socket.handshake.headers?.cookie === 'string') {
                try {
                    for (const part of socket.handshake.headers.cookie.split(';')) {
                        const eqIdx = part.indexOf('=');
                        if (eqIdx === -1) continue;
                        if (part.slice(0, eqIdx).trim() === 'token') {
                            token = decodeURIComponent(part.slice(eqIdx + 1).trim());
                            break;
                        }
                    }
                } catch (e) {}
            }

            if (!token || typeof token !== 'string') {
                return next(new Error('Authentication error: Token required'));
            }

            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            if (!decoded || !decoded.userId) {
                return next(new Error('Authentication error: Invalid token'));
            }

            const user = await User.findById(decoded.userId)
                .select('role approvalStatus accountStatus name')
                .lean();

            if (!user || user.accountStatus !== 'ACTIVE') {
                return next(new Error('Authentication error: Account inactive or removed'));
            }

            socket.userId = String(user._id);
            socket.userRole = user.role;
            socket.isApproved = (user.role === 'ADMIN' || user.approvalStatus === 'APPROVED');
            next();
        } catch (err) {
            return next(new Error('Authentication error: ' + err.message));
        }
    });

    io.on("connection", (socket) => {
        const authUserId = socket.userId;
        if (!authUserId) {
            socket.disconnect(true);
            return;
        }

        // Register authenticated socket immediately
        connectedUsers.set(socket.id, authUserId);
        if (!userSockets.has(authUserId)) {
            userSockets.set(authUserId, new Set());
            socket.broadcast.emit("user_status", { userId: authUserId, status: "online" });
        }
        userSockets.get(authUserId).add(socket.id);

        // Client join confirmation — strictly bound to JWT-verified socket.userId
        socket.on("join", async () => {
            connectedUsers.set(socket.id, authUserId);
            if (!userSockets.has(authUserId)) {
                userSockets.set(authUserId, new Set());
                socket.broadcast.emit("user_status", { userId: authUserId, status: "online" });
            }
            userSockets.get(authUserId).add(socket.id);

            if (socket.isApproved) {
                const currentOnlineUsers = Array.from(userSockets.keys());
                socket.emit("initial_online_users", currentOnlineUsers);
            }
        });

        // Triggered by the Active Members Modal Refresh button
        socket.on("get_online_users", () => {
            if (!socket.isApproved) return;
            const currentOnlineUsers = Array.from(userSockets.keys());
            socket.emit("initial_online_users", currentOnlineUsers);
        });

        // Explicit presence check (solves missed broadcast/background issues)
        socket.on("check_presence", async (targetId) => {
            if (!socket.isApproved || !targetId || !mongoose.Types.ObjectId.isValid(String(targetId))) return;
            const targetStr = String(targetId);
            const isOnline = userSockets.has(targetStr);
            if (isOnline) {
                socket.emit("user_status", { userId: targetStr, status: "online" });
            } else {
                const user = await User.findById(targetStr).select('lastSeen').lean();
                if (user) {
                    socket.emit("user_status", { userId: targetStr, status: "offline", lastSeen: user.lastSeen });
                }
            }
        });

        // Admin Approval Request
        socket.on("user:approval-request", async (data) => {
            try {
                const admins = await User.find({ role: 'ADMIN', accountStatus: 'ACTIVE' }).select('_id').lean();
                admins.forEach(admin => {
                    const adminSocketIds = userSockets.get(admin._id.toString());
                    if (adminSocketIds) {
                        adminSocketIds.forEach(socketId => {
                            io.to(socketId).emit("new_approval_request", { ...(data || {}), userId: authUserId });
                        });
                    }
                });
            } catch (e) {}
        });

        // Admin Approves User (Strictly Admin Only)
        socket.on("admin:approve-user", (userId) => {
            if (socket.userRole !== 'ADMIN' || !userId) return;
            const targetSockets = userSockets.get(String(userId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("user:approval-approved", { message: "Account approved" });
                });
            }
        });

        // Admin Rejects User (Strictly Admin Only)
        socket.on("admin:reject-user", (userId) => {
            if (socket.userRole !== 'ADMIN' || !userId) return;
            const targetSockets = userSockets.get(String(userId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("user:approval-rejected", { message: "Account rejected" });
                });
            }
        });

        // Admin Removes User (Strictly Admin Only)
        socket.on("admin:remove-user", (userId) => {
            if (socket.userRole !== 'ADMIN' || !userId) return;
            const targetSockets = userSockets.get(String(userId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("user:removed", { message: "Account removed by administrator" });
                });
            }
        });

        // Direct Messaging - 1-to-1
        socket.on("send_message", async (data) => {
            try {
                if (!socket.isApproved || !data) return;
                const { receiverId, content, messageType, iv, encryptionVersion, senderKeyId, recipientKeyId } = data;
                const senderId = authUserId; // Always enforce JWT identity

                if (!receiverId || !mongoose.Types.ObjectId.isValid(String(receiverId))) return;
                if (typeof content !== 'string' || !content) return;
                if (!(await arePeers(senderId, receiverId))) return;

                const receiver = await User.findById(receiverId).select('_id accountStatus approvalStatus pushSubscriptions');
                if (!receiver || receiver.accountStatus !== 'ACTIVE') return;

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

                const receiverSockets = userSockets.get(String(receiverId));
                if (receiverSockets) {
                    receiverSockets.forEach(socketId => {
                        io.to(socketId).emit("receive_message", msg);
                    });
                }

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

                socket.emit("message_sent", msg);
            } catch (err) {
                console.error("Socket error on send_message:", err);
            }
        });

        // Project Group Messaging — Strictly verified members only
        socket.on("join_project", async (projectId) => {
            if (!socket.isApproved || !projectId) return;
            const allowed = await isProjectMember(projectId, authUserId);
            if (allowed) {
                socket.join(String(projectId));
            }
        });

        socket.on("send_project_message", async (data, callback) => {
            try {
                if (!socket.isApproved || !data) {
                    if (typeof callback === 'function') callback({ status: 'error', error: 'Unauthorized account' });
                    return;
                }

                const { senderId, projectId, content, messageType, replyTo, clientMessageId, iv, encryptionVersion, senderKeyId, recipientKeyId, extraEnvelopes, selfDestructDuration, viewOnce } = data;

                // Strictly enforce senderId matches JWT-verified authUserId
                if (senderId && String(senderId) !== authUserId) {
                    console.warn('[Security] Blocked spoofed senderId from socket:', socket.id, 'auth:', authUserId, 'sender:', senderId);
                    if (typeof callback === 'function') callback({ status: 'error', error: 'Unauthorized sender' });
                    return;
                }

                const effectiveSenderId = authUserId;
                const allowed = await isProjectMember(projectId, effectiveSenderId);
                if (!allowed) {
                    if (typeof callback === 'function') callback({ status: 'error', error: 'Unauthorized project access' });
                    return;
                }

                // Ensure socket is joined to the verified project room
                socket.join(String(projectId));

                // Resolve receiver for project message if not provided
                let effectiveReceiverId = data.receiverId || null;
                if (!effectiveReceiverId && projectId) {
                    try {
                        const proj = await Project.findById(projectId).select('admin collaborators').lean();
                        if (proj) {
                            const allMembers = [proj.admin, ...(proj.collaborators || [])].filter(Boolean);
                            const other = allMembers.find(m => String(m) !== effectiveSenderId);
                            if (other) effectiveReceiverId = other;
                        }
                    } catch (e) {}
                }

                let msgData = {
                    sender: effectiveSenderId,
                    receiver: effectiveReceiverId || undefined,
                    projectId: projectId,
                    content,
                    iv: iv || null,
                    encryptionVersion: encryptionVersion || 0,
                    senderKeyId: senderKeyId || null,
                    recipientKeyId: recipientKeyId || null,
                    messageType: messageType || 'TEXT',
                    selfDestructDuration: Number(selfDestructDuration) || 0,
                    expiresAt: Number(selfDestructDuration) > 0 ? new Date(Date.now() + Number(selfDestructDuration) * 1000) : null,
                    viewOnce: Boolean(viewOnce),
                    viewed: false
                };
                if (replyTo && mongoose.Types.ObjectId.isValid(String(replyTo))) {
                    msgData.replyTo = replyTo;
                }
                if (clientMessageId) {
                    msgData.clientMessageId = String(clientMessageId);
                }
                if (Array.isArray(extraEnvelopes) && extraEnvelopes.length > 0 && (!messageType || messageType === 'TEXT')) {
                    msgData.extraEnvelopes = extraEnvelopes
                        .slice(0, 3)
                        .filter(env =>
                            env &&
                            typeof env.recipientKeyId === 'string' && env.recipientKeyId.length > 0 && env.recipientKeyId.length <= 128 &&
                            typeof env.content === 'string' && env.content.length > 0 && env.content.length <= 65536
                        )
                        .map(env => ({
                            recipientKeyId: env.recipientKeyId,
                            content: env.content,
                            iv: typeof env.iv === 'string' && env.iv.length <= 128 ? env.iv : null
                        }));
                }

                let msg;
                let isDuplicateReplay = false;
                try {
                    msg = await Message.create(msgData);
                } catch (createErr) {
                    if (createErr.code === 11000 && clientMessageId) {
                        msg = await Message.findOne({ clientMessageId: String(clientMessageId) });
                        if (!msg) throw createErr;
                        isDuplicateReplay = true;
                    } else {
                        throw createErr;
                    }
                }

                msg = await msg.populate('sender', 'name email profilePicture');
                msg = await msg.populate('receiver', 'name email profilePicture');
                msg = await msg.populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted createdAt senderKeyId recipientKeyId', populate: { path: 'sender', select: 'name email' } });

                if (!isDuplicateReplay) {
                    io.to(String(projectId)).emit("receive_project_message", msg);
                }

                if (typeof callback === 'function') {
                    callback({ status: 'ok', messageId: msg._id });
                }

                // Non-blocking Background Push Notifications
                if (!isDuplicateReplay) {
                    (async () => {
                        try {
                            const project = await Project.findById(projectId).populate('collaborators', '_id').populate('admin', '_id').lean();
                            if (project) {
                                const memberMap = new Map();
                                if (project.admin) {
                                    memberMap.set(String(project.admin._id || project.admin), project.admin);
                                }
                                if (Array.isArray(project.collaborators)) {
                                    project.collaborators.forEach(c => {
                                        if (c) memberMap.set(String(c._id || c), c);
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

        socket.on("clear_project_chat", async (projectId) => {
            if (!socket.isApproved || !projectId) return;
            const proj = await Project.findById(projectId).select('admin').lean();
            if (proj && (socket.userRole === 'ADMIN' || String(proj.admin) === authUserId)) {
                io.to(String(projectId)).emit("chat_cleared");
            }
        });

        // Project Message Edit (Sender Ownership Enforced)
        socket.on("edit_project_message", async (data, callback) => {
            try {
                if (!socket.isApproved || !data) {
                    if (typeof callback === 'function') callback({ status: 'error', message: 'Unauthorized' });
                    return;
                }
                const { messageId, newContent, newIv, encryptionVersion } = data;
                if (!mongoose.Types.ObjectId.isValid(String(messageId))) {
                    if (typeof callback === 'function') callback({ status: 'error', message: 'Invalid message ID' });
                    return;
                }

                const msg = await Message.findById(messageId);
                if (msg && msg.sender.toString() === authUserId && !msg.deleted) {
                    msg.content = newContent;
                    if (newIv !== undefined) msg.iv = newIv;
                    if (encryptionVersion !== undefined) msg.encryptionVersion = encryptionVersion;
                    msg.edited = true;
                    msg.editedAt = new Date();
                    await msg.save();
                    const populatedMsg = await Message.findById(messageId)
                        .populate('sender', 'name email profilePicture')
                        .populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted createdAt senderKeyId recipientKeyId', populate: { path: 'sender', select: 'name email' } });
                    io.to(String(msg.projectId)).emit("message_edited", populatedMsg);
                    if (typeof callback === 'function') callback({ status: 'ok', message: populatedMsg });
                } else {
                    if (typeof callback === 'function') callback({ status: 'error', message: 'Message not found or not editable' });
                }
            } catch (err) {
                console.error("Edit error:", err);
                if (typeof callback === 'function') callback({ status: 'error', message: err.message });
            }
        });

        // Project Message Delete (Sender Ownership Enforced)
        socket.on("delete_project_message", async (data) => {
            try {
                if (!socket.isApproved || !data) return;
                const { messageId } = data;
                if (!mongoose.Types.ObjectId.isValid(String(messageId))) return;

                const msg = await Message.findById(messageId);
                if (msg && msg.sender.toString() === authUserId) {
                    msg.deleted = true;
                    msg.deletedAt = new Date();
                    msg.content = "This message was deleted";
                    await msg.save();
                    io.to(String(msg.projectId)).emit("message_deleted", { messageId, projectId: String(msg.projectId) });
                }
            } catch (err) { console.error("Delete error:", err); }
        });

        // Project Message Reaction (Project Membership Enforced)
        socket.on("project_message_reaction", async (data) => {
            try {
                if (!socket.isApproved || !data) return;
                const { messageId, reaction } = data;
                if (!mongoose.Types.ObjectId.isValid(String(messageId)) || typeof reaction !== 'string') return;

                const msg = await Message.findById(messageId);
                if (!msg || msg.deleted) return;
                const allowed = await isProjectMember(msg.projectId, authUserId);
                if (!allowed) return;

                const existingIndex = msg.reactions.findIndex(r => r.user.toString() === authUserId);
                if (existingIndex > -1) {
                    if (msg.reactions[existingIndex].reaction === reaction) {
                        msg.reactions.splice(existingIndex, 1);
                    } else {
                        msg.reactions[existingIndex].reaction = reaction;
                    }
                } else {
                    msg.reactions.push({ user: authUserId, reaction });
                }
                await msg.save();
                const populatedMsg = await Message.findById(messageId)
                    .populate('sender', 'name email profilePicture')
                    .populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted createdAt senderKeyId recipientKeyId', populate: { path: 'sender', select: 'name email' } });
                io.to(String(msg.projectId)).emit("message_reaction_updated", populatedMsg);
            } catch (err) { console.error("Reaction error:", err); }
        });

        // Ticks - Delivered & Seen for Project
        socket.on("project_message_delivered", async (data) => {
            try {
                if (!socket.isApproved || !data) return;
                const { messageId } = data;
                if (!mongoose.Types.ObjectId.isValid(String(messageId))) return;

                const msg = await Message.findById(messageId);
                if (!msg || msg.sender.toString() === authUserId || msg.status !== 'SENT') return;
                const allowed = await isProjectMember(msg.projectId, authUserId);
                if (!allowed) return;

                msg.status = 'DELIVERED';
                await msg.save();
                io.to(String(msg.projectId)).emit("message_status_update", { messageId, status: 'DELIVERED', projectId: String(msg.projectId) });
            } catch (err) { }
        });

        socket.on("project_messages_seen", async (data) => {
            try {
                if (!socket.isApproved || !data?.projectId) return;
                const { projectId } = data;
                const allowed = await isProjectMember(projectId, authUserId);
                if (!allowed) return;

                await Message.updateMany(
                    { projectId, sender: { $ne: authUserId }, status: { $ne: 'READ' } },
                    { $set: { status: 'READ' } }
                );
                io.to(String(projectId)).emit("project_status_read", { projectId, readerId: authUserId });
            } catch (err) { }
        });

        // Project Typing
        socket.on("typing_project", async ({ projectId, name }) => {
            if (!socket.isApproved || !projectId) return;
            const allowed = await isProjectMember(projectId, authUserId);
            if (allowed) {
                socket.to(String(projectId)).emit("display_typing_project", { senderId: authUserId, projectId, name });
            }
        });

        socket.on("stop_typing_project", async ({ projectId }) => {
            if (!socket.isApproved || !projectId) return;
            const allowed = await isProjectMember(projectId, authUserId);
            if (allowed) {
                socket.to(String(projectId)).emit("hide_typing_project", { senderId: authUserId, projectId });
            }
        });

        socket.on("typing", async ({ receiverId }) => {
            if (!socket.isApproved || !receiverId) return;
            if (!(await arePeers(authUserId, receiverId))) return;
            const receiverSockets = userSockets.get(String(receiverId));
            if (receiverSockets) {
                receiverSockets.forEach(socketId => {
                    io.to(socketId).emit("display_typing", { senderId: authUserId });
                });
            }
        });

        // Voice & Video Call Signaling (JWT-verified identity + peer check)
        socket.on("call-user", async (data) => {
            if (!socket.isApproved || !data) return;
            const { receiverId, callId, callerName, callerAvatar, callerEmail, callType } = data;
            if (!(await arePeers(authUserId, receiverId))) return;
            const receiverSockets = userSockets.get(String(receiverId));
            if (receiverSockets && receiverSockets.size > 0) {
                receiverSockets.forEach(socketId => {
                    io.to(socketId).emit("incoming-call", { 
                        callerId: authUserId, 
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

        socket.on("accept-call", async (data) => {
            if (!socket.isApproved || !data) return;
            const { callerId, callId, callType } = data;
            if (!(await arePeers(authUserId, callerId))) return;
            const callerSockets = userSockets.get(String(callerId));
            if (callerSockets) {
                callerSockets.forEach(socketId => {
                    io.to(socketId).emit("call-accepted", { receiverId: authUserId, callId, callType: callType || 'voice' });
                });
            }
        });

        socket.on("reject-call", async (data) => {
            if (!socket.isApproved || !data) return;
            const { callerId, callId, reason } = data;
            if (!(await arePeers(authUserId, callerId))) return;
            const callerSockets = userSockets.get(String(callerId));
            if (callerSockets) {
                callerSockets.forEach(socketId => {
                    io.to(socketId).emit("call-rejected", { receiverId: authUserId, callId, reason: reason || "declined" });
                });
            }
        });

        socket.on("end-call", async (data) => {
            if (!socket.isApproved || !data) return;
            const { targetId, callId } = data;
            if (!(await arePeers(authUserId, targetId))) return;
            const targetSockets = userSockets.get(String(targetId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("call-ended", { callId });
                });
            }
        });

        socket.on("webrtc-offer", async (data) => {
            if (!socket.isApproved || !data) return;
            const { targetId, offer, callId } = data;
            if (!(await arePeers(authUserId, targetId))) return;
            const targetSockets = userSockets.get(String(targetId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("webrtc-offer", { offer, callId });
                });
            }
        });

        socket.on("webrtc-answer", async (data) => {
            if (!socket.isApproved || !data) return;
            const { targetId, answer, callId } = data;
            if (!(await arePeers(authUserId, targetId))) return;
            const targetSockets = userSockets.get(String(targetId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("webrtc-answer", { answer, callId });
                });
            }
        });

        socket.on("webrtc-ice-candidate", async (data) => {
            if (!socket.isApproved || !data) return;
            const { targetId, candidate, callId } = data;
            if (!(await arePeers(authUserId, targetId))) return;
            const targetSockets = userSockets.get(String(targetId));
            if (targetSockets) {
                targetSockets.forEach(socketId => {
                    io.to(socketId).emit("webrtc-ice-candidate", { candidate, callId });
                });
            }
        });

        // Save a call record to DB and broadcast to both users
        socket.on("call-save-record", async (data) => {
            try {
                if (!socket.isApproved || !data) return;
                const { callId, callerId, receiverId, projectId, status, duration } = data;
                const callerIdStr = callerId?.toString();
                const receiverIdStr = receiverId?.toString();
                if (authUserId !== callerIdStr && authUserId !== receiverIdStr) return;

                if (projectId) {
                    const allowed = await isProjectMember(projectId, authUserId);
                    if (!allowed) return;
                }

                const existing = await Message.findOne({ 'callMeta.callId': callId, messageType: 'CALL_RECORD' });
                if (existing) {
                    const populated = await existing.populate('sender', 'name email');
                    const emitTo = [callerIdStr, receiverIdStr];
                    emitTo.forEach(uid => {
                        const sockets = userSockets.get(uid);
                        if (sockets) sockets.forEach(sid => io.to(sid).emit('voice-call:record', populated));
                    });
                    return;
                }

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

        // 1. Self-Destruct Message Delete (Membership Verified)
        socket.on("message:self_destruct", async ({ messageId }) => {
            try {
                if (!socket.isApproved || !messageId || !mongoose.Types.ObjectId.isValid(String(messageId))) return;
                const msg = await Message.findById(messageId).select('projectId expiresAt selfDestructDuration').lean();
                if (!msg) return;
                const allowed = await isProjectMember(msg.projectId, authUserId);
                if (!allowed) return;

                await Message.findByIdAndDelete(messageId);
                io.to(String(msg.projectId)).emit("message_deleted", { messageId, projectId: String(msg.projectId) });
            } catch (err) {
                console.error("[Socket] self_destruct error:", err);
            }
        });

        // 2. View-Once Opened (Membership Verified, auto-dissolve and shred after 5s)
        socket.on("message:view_once_opened", async ({ messageId }) => {
            try {
                if (!socket.isApproved || !messageId || !mongoose.Types.ObjectId.isValid(String(messageId))) return;
                const msg = await Message.findById(messageId).select('projectId viewOnce').lean();
                if (!msg) return;
                const allowed = await isProjectMember(msg.projectId, authUserId);
                if (!allowed) return;

                const targetProjectId = String(msg.projectId);
                setTimeout(async () => {
                    try {
                        await Message.findByIdAndDelete(messageId);
                        io.to(targetProjectId).emit("message_deleted", { messageId, projectId: targetProjectId });
                    } catch (e) {
                        console.error("[Socket] view_once deletion error:", e);
                    }
                }, 5000);
            } catch (err) {
                console.error("[Socket] view_once_opened error:", err);
            }
        });

        // 3. Watch Together (Synchronized YouTube Video player, Membership Verified)
        socket.on("watch_together:action", async (payload) => {
            if (!socket.isApproved) return;
            const { projectId } = payload || {};
            if (!projectId) return;
            const allowed = await isProjectMember(projectId, authUserId);
            if (!allowed) return;

            socket.to(String(projectId)).emit("watch_together:sync", payload);

            try {
                const project = await Project.findById(projectId).select('admin collaborators').lean();
                if (project) {
                    const allMembers = [project.admin, ...(project.collaborators || [])];
                    allMembers.forEach(mem => {
                        if (!mem) return;
                        const mId = mem._id ? mem._id.toString() : mem.toString();
                        if (mId !== authUserId) {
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
        });

        // 4. Live Virtual Touch / Heartbeat Sync (Membership Verified)
        socket.on("virtual_touch:state", async (payload) => {
            if (!socket.isApproved) return;
            const { projectId } = payload || {};
            if (!projectId) return;
            const allowed = await isProjectMember(projectId, authUserId);
            if (allowed) {
                socket.to(String(projectId)).emit("virtual_touch:peer_state", payload);
            }
        });

        // 5. One-Tap Remote Emergency Wipe (Membership Verified)
        socket.on("remote_wipe:execute", async ({ projectId }, callback) => {
            try {
                if (!socket.isApproved || !projectId) {
                    if (typeof callback === 'function') callback({ success: false, error: 'Unauthorized' });
                    return;
                }
                const allowed = await isProjectMember(projectId, authUserId);
                if (!allowed) {
                    if (typeof callback === 'function') callback({ success: false, error: 'Unauthorized project access' });
                    return;
                }

                await Message.deleteMany({ projectId });
                io.to(String(projectId)).emit("chat_cleared", { projectId });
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
                        socket.broadcast.emit("user_status", { userId, status: "offline", lastSeen: new Date() });
                        User.findByIdAndUpdate(userId, { lastSeen: new Date() }).exec();
                    }
                }
            }
        });
    });
};
