import Chat from '../models/Chat.js';
import Message from '../models/Message.js';
import Project from '../models/Project.js';
import mongoose from 'mongoose';

export const getUserChats = async (req, res) => {
    try {
        const chats = await Chat.find({ participants: req.user._id })
            .populate('participants', 'name email profilePicture lastSeen role')
            .populate('lastMessage')
            .sort({ updatedAt: -1 })
            .lean();

        res.status(200).json(chats);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Error fetching chats' });
    }
};

export const getMessages = async (req, res) => {
    try {
        const { userId } = req.params; // The other user's ID
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID' });
        }
        const currentUserId = req.user._id;

        const messages = await Message.find({
            $or: [
                { sender: currentUserId, receiver: userId },
                { sender: userId, receiver: currentUserId }
            ]
        }).sort({ createdAt: 1, _id: 1 }).lean();

        res.status(200).json(messages);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Error fetching messages' });
    }
};

export const getProjectMessages = async (req, res) => {
    try {
        const { projectId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(projectId)) {
            return res.status(400).json({ message: 'Invalid project ID' });
        }
        const limit = Math.min(parseInt(req.query.limit) || 40, 100);
        const { before, beforeId, after, afterId } = req.query;

        let query = { projectId };
        if (beforeId && mongoose.Types.ObjectId.isValid(beforeId)) {
            query._id = { $lt: new mongoose.Types.ObjectId(beforeId) };
        } else if (before) {
            const beforeDate = new Date(before);
            if (!isNaN(beforeDate.getTime())) {
                query.createdAt = { $lt: beforeDate };
            }
        } else if (afterId && mongoose.Types.ObjectId.isValid(afterId)) {
            query._id = { $gt: new mongoose.Types.ObjectId(afterId) };
        } else if (after) {
            const afterDate = new Date(after);
            if (!isNaN(afterDate.getTime())) {
                query.createdAt = { $gt: afterDate };
            }
        }

        // Run authorization check and indexed message query in parallel to save a full DB roundtrip
        const [project, messages] = await Promise.all([
            Project.findById(projectId).select('admin collaborators').lean(),
            Message.find(query)
                .select('sender receiver projectId content iv encryptionVersion messageType replyTo clientMessageId edited deleted reactions status createdAt callMeta senderKeyId recipientKeyId extraEnvelopes')
                .populate('sender', 'name email')
                .populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted createdAt senderKeyId recipientKeyId', populate: { path: 'sender', select: 'name email' } })
                .sort(beforeId || afterId ? { _id: -1 } : { createdAt: -1, _id: -1 })
                .limit(limit)
                .lean()
        ]);

        if (!project) return res.status(404).json({ message: 'Project not found' });

        const userIdStr = req.user._id.toString();
        const isMember = (project.admin && project.admin.toString() === userIdStr) ||
            (Array.isArray(project.collaborators) && project.collaborators.some(id => id && id.toString() === userIdStr));
        if (!isMember) return res.status(403).json({ message: 'Unauthorized project access' });

        // Reverse so oldest first for frontend rendering
        messages.reverse();

        res.status(200).json(messages);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Error fetching project messages' });
    }
};

export const clearProjectChat = async (req, res) => {
    try {
        const { projectId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(projectId)) {
            return res.status(400).json({ message: 'Invalid project ID' });
        }

        // Strict Authorization: Only project admin can wipe history
        const project = await Project.findById(projectId);
        if (!project) return res.status(404).json({ message: 'Project not found' });
        if (project.admin.toString() !== req.user._id.toString()) {
            return res.status(403).json({ message: 'Only project administrators can wipe history' });
        }

        await Message.deleteMany({ projectId });
        res.status(200).json({ message: 'Chat cleared successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Error clearing project messages' });
    }
};

export const recoverRecentMessages = async (req, res) => {
    try {
        const { projectId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(projectId)) {
            return res.status(400).json({ message: 'Invalid project ID' });
        }
        const validLimits = [50, 100, 250, 500];
        let limit = parseInt(req.query.limit);
        if (!validLimits.includes(limit)) limit = 100;

        // Strict Authorized Isolation: Must be a member of the project
        const project = await Project.findById(projectId);
        if (!project) return res.status(404).json({ message: 'Project not found' });

        const isMember = project.admin.toString() === req.user._id.toString() ||
            project.collaborators.some(id => id.toString() === req.user._id.toString());
        if (!isMember) return res.status(403).json({ message: 'Unauthorized project recovery' });

        const messages = await Message.find({ projectId })
            .select('sender receiver projectId content iv encryptionVersion messageType replyTo clientMessageId edited deleted reactions status createdAt callMeta senderKeyId recipientKeyId extraEnvelopes')
            .populate('sender', 'name email profilePicture')
            .populate({ path: 'replyTo', select: 'content sender iv encryptionVersion messageType deleted createdAt senderKeyId recipientKeyId', populate: { path: 'sender', select: 'name email' } })
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit)
            .lean();

        // Reverse so oldest first for frontend rendering
        messages.reverse();

        res.status(200).json(messages);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Error recovering project messages' });
    }
};

export const askAI = async (req, res) => {
    try {
        const { prompt } = req.body;
        if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
            return res.status(400).json({ message: 'Valid prompt (max 4000 chars) is required' });
        }

        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            return res.status(500).json({ message: 'AI is not configured on the server.' });
        }

        const modelsToTry = ['gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-3.1-flash'];
        let fetchResponse;
        let lastErrData = null;

        for (const model of modelsToTry) {
            fetchResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }]
                })
            });

            if (fetchResponse.ok) {
                break; // Found a working model!
            }

            lastErrData = await fetchResponse.json().catch(() => ({}));
            console.error(`Gemini API Error with ${model}:`, lastErrData);

            // If the error isn't related to demand (503) or rate limits (429), break immediately 
            if (lastErrData?.error?.code !== 503 && lastErrData?.error?.code !== 429) {
                break;
            }
        }

        if (!fetchResponse || !fetchResponse.ok) {
            return res.status(502).json({ message: lastErrData?.error?.message || 'Failed to get AI response' });
        }

        const data = await fetchResponse.json();
        const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

        if (!aiText) {
            return res.status(500).json({ message: 'Invalid AI response format' });
        }

        res.status(200).json({ response: aiText });
    } catch (err) {
        console.error('Error in askAI:', err);
        res.status(500).json({ message: 'Internal server error during AI request' });
    }
};
